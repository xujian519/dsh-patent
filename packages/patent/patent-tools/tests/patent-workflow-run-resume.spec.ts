import { describe, expect, it } from 'vitest'
import { join } from 'node:path'
import { type PatentModelPort } from '@deepseek-ai/dsh-patent-core'
import { caseWorkflowRunsDir } from '@deepseek-ai/dsh-patent-core-host'
import { JsonFileWorkflowRunStore } from '@deepseek-ai/dsh-patent-workflow'
import { putArtifact } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { resolveCaseDir } from '../src/tool/internal/workflow-helpers.ts'
import {
  createPatentWorkflowRunTool,
  renderWorkflowRun,
  type PatentWorkflowRunOutput,
} from '../src/tool/patent-workflow-run.ts'
import {
  createTempRoot,
  exec,
  fakeModel,
  fakeSearch,
  toolExec,
  useSpecLifecycle,
} from './patent-workflow-run-support.ts'

useSpecLifecycle()

describe('patent_workflow_run — resume and recovery', () => {
  it('resumes a persisted approval pause without rerunning upstream model stages', async () => {
    const temp = await createTempRoot()
    let modelCalls = 0
    const baseModel = fakeModel()
    const model: PatentModelPort = {
      stream: (request) => {
        modelCalls += 1
        return baseModel.stream(request)
      },
    }
    const tool = createPatentWorkflowRunTool({ model, search: fakeSearch, cwd: temp })
    const args = { manifestId: 'patent_disclosure_v1', input: 'technical disclosure', caseId: 'case-resume' }
    const baseRunId = 'case-resume__patent_disclosure_v1'

    const paused = (await tool.execute(args, exec)) as PatentWorkflowRunOutput
    expect(paused.interruptNote).toContain('审批门暂停')
    expect(paused.runId).toBe(baseRunId)
    const callsAfterPause = modelCalls
    expect(callsAfterPause).toBeGreaterThan(0)

    const resumed = (await tool.execute(
      { ...args, approveStageIds: ['review_gate'] },
      exec,
    )) as PatentWorkflowRunOutput
    expect(resumed.interruptNote).toBeUndefined()
    expect(resumed.runId).toBe(`${baseRunId}__resume-1`)
    expect(resumed.resumeNote).toContain(`复用 ${baseRunId} 的门前产出`)
    expect(resumed.persistNote).toContain(`${baseRunId}__resume-1.json`)
    expect(resumed.stages?.slice(0, paused.stages?.length)).toEqual(paused.stages)
    expect(modelCalls).toBe(callsAfterPause)
    expect(renderWorkflowRun(resumed)).toContain(resumed.resumeNote)

    // 原中断记录保持可读；再次续跑分配下一个空闲 runId，不覆盖任何已有记录。
    const again = (await tool.execute(
      { ...args, approveStageIds: ['review_gate'] },
      exec,
    )) as PatentWorkflowRunOutput
    expect(again.runId).toBe(`${baseRunId}__resume-2`)
    expect(modelCalls).toBe(callsAfterPause)
    const store = new JsonFileWorkflowRunStore(join(temp, caseWorkflowRunsDir('case-resume')))
    expect((await store.loadRun(baseRunId))?.interrupted?.stageId).toBe('review_gate')
    expect((await store.loadRun(`${baseRunId}__resume-1`))?.interrupted).toBeUndefined()
    expect(new Set(await store.listRuns())).toEqual(new Set([baseRunId, `${baseRunId}__resume-1`, `${baseRunId}__resume-2`]))
  })

  it('refuses artifact injection when a saved recovery point would be resumed', async () => {
    const temp = await createTempRoot()
    let modelCalls = 0
    const baseModel = fakeModel()
    const model: PatentModelPort = {
      stream: (request) => {
        modelCalls += 1
        return baseModel.stream(request)
      },
    }
    const tool = createPatentWorkflowRunTool({ model, search: fakeSearch, cwd: temp })
    const args = { manifestId: 'patent_disclosure_v1', input: 'technical disclosure', caseId: 'case-resume-conflict' }

    const paused = (await tool.execute(args, exec)) as PatentWorkflowRunOutput
    expect(paused.interruptNote).toContain('审批门暂停')
    const callsAfterPause = modelCalls
    const caseDir = resolveCaseDir('case-resume-conflict', temp)
    const receipt = await putArtifact(caseDir, {
      name: 'claims_draft',
      text: '1. 一种装置，包括壳体。',
      stageId: 'draft_claims',
      manifestId: 'patent_disclosure_v1',
      runId: 'seed',
    })
    const store = new JsonFileWorkflowRunStore(join(temp, caseWorkflowRunsDir('case-resume-conflict')))
    const before = new Set(await store.listRuns())

    await expect(tool.execute({
      ...args,
      approveStageIds: ['review_gate'],
      artifacts: [{ name: 'claims_draft', ref: receipt.ref }],
    }, exec)).rejects.toThrow(/可恢复的中断记录[\s\S]*换一个 caseId[\s\S]*workflow-runs\//u)

    expect(modelCalls).toBe(callsAfterPause)
    expect(new Set(await store.listRuns())).toEqual(before)
  })

  it('resumes when every injected artifact is overridden by explicit claims', async () => {
    const temp = await createTempRoot()
    let modelCalls = 0
    const baseModel = fakeModel()
    const model: PatentModelPort = {
      stream: (request) => {
        modelCalls += 1
        return baseModel.stream(request)
      },
    }
    const tool = createPatentWorkflowRunTool({ model, search: fakeSearch, cwd: temp })
    const claims = '1. 一种装置，包括壳体。'
    const args = {
      manifestId: 'patent_disclosure_v1',
      input: 'technical disclosure',
      caseId: 'case-resume-overridden',
      claims,
    }

    const paused = (await tool.execute(args, exec)) as PatentWorkflowRunOutput
    expect(paused.interruptNote).toContain('审批门暂停')
    const callsAfterPause = modelCalls
    const caseDir = resolveCaseDir('case-resume-overridden', temp)
    const receipt = await putArtifact(caseDir, {
      name: 'claims_draft',
      text: '1. 一种装置。',
      stageId: 'draft_claims',
      manifestId: 'patent_disclosure_v1',
      runId: 'seed',
    })

    const resumed = (await tool.execute({
      ...args,
      approveStageIds: ['review_gate'],
      artifacts: [{ name: 'claims_draft', ref: receipt.ref }],
    }, exec)) as PatentWorkflowRunOutput

    expect(resumed.interruptNote).toBeUndefined()
    expect(resumed.runId).toBe('case-resume-overridden__patent_disclosure_v1__resume-1')
    expect(resumed.resumeNote).toContain('复用')
    expect(resumed.artifactsOverridden).toEqual([{ name: 'claims_draft', digest: receipt.ref.split('@')[1] }])
    expect(modelCalls).toBe(callsAfterPause)
  })

  it('refuses resumePaused without caseId or beside approval grants and artifacts', async () => {
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: fakeSearch })
    await expect(tool.execute(
      { manifestId: 'patent_disclosure_v1', input: 'x', resumePaused: true },
      exec,
    )).rejects.toThrow('resumePaused 需要 caseId')
    await expect(tool.execute(
      {
        manifestId: 'patent_disclosure_v1',
        input: 'x',
        caseId: 'case-resume-conflict',
        resumePaused: true,
        approveStageIds: ['review_gate'],
      },
      exec,
    )).rejects.toThrow('resumePaused 与 approveStageIds')
    await expect(tool.execute(
      {
        manifestId: 'patent_disclosure_v1',
        input: 'x',
        caseId: 'case-resume-conflict',
        resumePaused: true,
        artifacts: [{ name: 'claims_draft', ref: 'claims_draft@0123456789ab' }],
      },
      exec,
    )).rejects.toThrow('resumePaused 与 artifacts')
    await expect(tool.execute(
      { graph: 'novelty', input: 'x', resumePaused: true },
      exec,
    )).rejects.toThrow('resumePaused 仅支持 manifest')
  })

  it('continues a paused run with resumePaused and asks the gate again', async () => {
    const temp = await createTempRoot()
    let modelCalls = 0
    const baseModel = fakeModel()
    const model: PatentModelPort = {
      stream: (request) => {
        modelCalls += 1
        return baseModel.stream(request)
      },
    }
    const tool = createPatentWorkflowRunTool({ model, search: fakeSearch, cwd: temp })
    const args = { manifestId: 'patent_disclosure_v1', input: 'technical disclosure', caseId: 'case-resume-paused' }
    const baseRunId = 'case-resume-paused__patent_disclosure_v1'

    const paused = (await tool.execute(args, exec)) as PatentWorkflowRunOutput
    expect(paused.interruptNote).toContain('审批门暂停')
    const callsAfterPause = modelCalls

    const resumed = (await tool.execute({ ...args, resumePaused: true }, exec)) as PatentWorkflowRunOutput
    expect(resumed.runId).toBe(`${baseRunId}__resume-1`)
    expect(resumed.resumeNote).toContain(`复用 ${baseRunId} 的门前产出`)
    expect(resumed.resumeNote).toContain('审批门会重新询问')
    expect(resumed.stages?.slice(0, paused.stages?.length)).toEqual(paused.stages)
    // 门前阶段不重跑；开关关闭时没有放行名单，门再次暂停而不是被跳过。
    expect(modelCalls).toBe(callsAfterPause)
    expect(resumed.interruptNote).toContain('审批门暂停')
  })

  it('continues a paused run with resumePaused and lets the live gate ask again', async () => {
    const temp = await createTempRoot()
    let decisions = 0
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      search: fakeSearch,
      cwd: temp,
      approveStageGates: true,
      approval: () => ({
        policyOf: () => 'ask',
        request: async () => (decisions++ === 0 ? 'rejected' : 'allowed-once'),
      }),
    })
    const args = { manifestId: 'patent_disclosure_v1', input: 'technical disclosure', caseId: 'case-resume-live' }
    const baseRunId = 'case-resume-live__patent_disclosure_v1'
    const liveExec = toolExec(true)

    const paused = (await tool.execute(args, liveExec)) as PatentWorkflowRunOutput
    expect(paused.interruptNote).toContain('审批门')

    const resumed = (await tool.execute({ ...args, resumePaused: true }, liveExec)) as PatentWorkflowRunOutput
    expect(resumed.runId).toBe(`${baseRunId}__resume-1`)
    expect(resumed.resumeNote).toContain('审批门会重新询问')
    expect(resumed.interruptNote).toBeUndefined()
  })

  it('reports a full rerun when an old paused record has no recovery point', async () => {
    const temp = await createTempRoot()
    let modelCalls = 0
    const baseModel = fakeModel()
    const model: PatentModelPort = {
      stream: (request) => {
        modelCalls += 1
        return baseModel.stream(request)
      },
    }
    const tool = createPatentWorkflowRunTool({ model, search: fakeSearch, cwd: temp })
    const args = { manifestId: 'patent_disclosure_v1', input: 'technical disclosure', caseId: 'case-legacy-resume' }
    const baseRunId = 'case-legacy-resume__patent_disclosure_v1'
    await tool.execute(args, exec)
    const callsAfterPause = modelCalls
    const store = new JsonFileWorkflowRunStore(join(temp, caseWorkflowRunsDir('case-legacy-resume')))
    const legacy = (await store.loadRun(baseRunId))!
    delete legacy.recovery
    await store.saveRun(legacy, baseRunId)

    const rerun = (await tool.execute(
      { ...args, approveStageIds: ['review_gate'] },
      exec,
    )) as PatentWorkflowRunOutput
    expect(rerun.runId).toBe(baseRunId)
    expect(rerun.resumeNote).toBe('续跑: 未找到可恢复的中断记录，本次整次重跑')
    expect(modelCalls).toBeGreaterThan(callsAfterPause)
  })

})
