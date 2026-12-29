import { describe, expect, it } from 'vitest'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { StageHandlerRegistry } from '@deepseek-ai/dsh-patent-core'
import { caseWorkflowRunsDir } from '@deepseek-ai/dsh-patent-core-host'
import { JsonFileWorkflowRunStore } from '@deepseek-ai/dsh-patent-workflow'
import { JobId } from '@deepseek-ai/dsh-jobs'
import { PatentToolError } from '../src/error.ts'
import {
  createPatentWorkflowRunTool,
  renderWorkflowRun,
  type PatentWorkflowRunOutput,
  type WorkflowRunJobRegistry,
} from '../src/tool/patent-workflow-run.ts'
import {
  createTempRoot,
  exec,
  fakeJobRegistry,
  fakeModel,
  fakeSearch,
  gatedModel,
  toolExec,
  useSpecLifecycle,
} from './patent-workflow-run-support.ts'

useSpecLifecycle()

describe('patent_workflow_run — background runs', () => {
  it('run_in_background registers a job and returns its id without running the stages inline', async () => {
    const { jobs, started, hooks } = fakeJobRegistry()
    // caseId 使 manifest 运行把结果写到 <cwd>/data/cases/<id>/workflow-runs；cwd 指向临时目录，
    // 否则产物落进仓库工作树。
    const temp = await createTempRoot()
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: fakeSearch, jobs: () => jobs, cwd: temp })
    const value = (await tool.execute(
      { manifestId: 'patent_disclosure_v1', input: 'technical disclosure', caseId: 'CN2024-0003', run_in_background: true },
      exec,
    )) as PatentWorkflowRunOutput

    expect(value).toMatchObject({
      ok: true,
      mode: 'manifest',
      manifestId: 'patent_disclosure_v1',
      background: true,
      jobId: 'patent-workflow-1',
    })
    expect(value.stages).toBeUndefined()
    expect(started[0]?.kind).toBe('patent-workflow')
    expect(started[0]?.label).toBe('patent_disclosure_v1 (CN2024-0003)')
    expect(renderWorkflowRun(value)).toContain('已在后台启动 job patent-workflow-1')

    // 工作流在 job 自己的信号下跑完，结算结果就是前台调用会返回的那段文本。
    const outcome = await hooks[0]!.done
    expect(outcome.status).toBe('completed')
    expect(outcome.detail).toBe('interrupted')
    expect(outcome.result).toContain('patent_workflow_run(patent_disclosure_v1)')
    expect(outcome.result).toContain('review_gate')

    // 审批门在 legal-gaps 反哺回路之后：放行后即使发生回退也不会跨过该门，运行跑到头。
    const done = fakeJobRegistry()
    const completeTool = createPatentWorkflowRunTool({ model: fakeModel(), search: fakeSearch, jobs: () => done.jobs })
    await completeTool.execute(
      {
        manifestId: 'patent_disclosure_v1',
        input: 'technical disclosure',
        run_in_background: true,
        approveStageIds: ['review_gate'],
      },
      exec,
    )
    await expect(done.hooks[0]!.done).resolves.toMatchObject({ status: 'completed', detail: 'completed' })
  })

  it('a background run pauses at the gate without asking the approval service', async () => {
    const { jobs, hooks } = fakeJobRegistry()
    let asked = 0
    const tool = createPatentWorkflowRunTool({
      model: fakeModel(),
      search: fakeSearch,
      jobs: () => jobs,
      approveStageGates: true,
      approval: () => ({
        policyOf: () => 'ask',
        request: async () => {
          asked += 1
          return 'allowed-once'
        },
      }),
    })
    await tool.execute(
      { manifestId: 'patent_disclosure_v1', input: 'technical disclosure', run_in_background: true },
      toolExec(true),
    )
    const outcome = await hooks[0]!.done
    expect(outcome.detail).toBe('interrupted')
    expect(asked).toBe(0)
  })

  it('a cancelled background job settles killed but keeps its run record and recovery point', async () => {
    const { port, release } = gatedModel()
    const { jobs, hooks } = fakeJobRegistry()
    const temp = await createTempRoot()
    const tool = createPatentWorkflowRunTool({ model: port, search: fakeSearch, jobs: () => jobs, cwd: temp })
    await tool.execute(
      {
        manifestId: 'patent_disclosure_v1',
        input: 'technical disclosure',
        caseId: 'CN2024-0004',
        run_in_background: true,
      },
      exec,
    )

    hooks[0]!.cancel()
    release()
    const outcome = await hooks[0]!.done
    // 取消只改变 job 状态；运行结果、记录与恢复点必须留下。
    expect(outcome.status).toBe('killed')
    expect(outcome.result).toContain('已取消')
    const runsDir = join(temp, caseWorkflowRunsDir('CN2024-0004'))
    const store = new JsonFileWorkflowRunStore(runsDir)
    const runId = (await readdir(runsDir)).find(name => name.endsWith('.json'))?.replace(/\.json$/u, '')
    const stored = runId === undefined ? undefined : await store.loadRun(runId)
    expect(stored?.interrupted?.data).toEqual({ cancelled: true })
    expect(stored?.recovery).toBeDefined()
    expect(stored?.completed).toBe(false)
  })

  it('a background job whose run fails loud settles failed, owned by the calling agent session', async () => {
    // A stage handler that fails loud (setup_required) propagates out of the run
    // instead of degrading, which is the failure the job must report.
    const handlers = new StageHandlerRegistry()
    handlers.register({
      name: 'extract',
      category: 'extract',
      execute: () => { throw new PatentToolError('setup_required', 'stage handler exploded') },
    })
    // The manifest also carries an approval gate; it must have a handler before
    // the run starts, or the run fails at that check instead of reaching extract.
    handlers.register({
      name: 'approval-gate',
      category: 'gate',
      execute: async () => ({ approval: 'APPROVED' }),
    })
    const { jobs, started, hooks } = fakeJobRegistry()
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: fakeSearch, handlers, jobs: () => jobs })
    await tool.execute(
      { manifestId: 'patent_disclosure_v1', input: 'technical disclosure', run_in_background: true },
      toolExec(true),
    )

    expect(started[0]?.owner).toBe('sess-1')
    expect(started[0]?.label).toBe('patent_disclosure_v1')
    const outcome = await hooks[0]!.done
    expect(outcome).toMatchObject({ status: 'failed', detail: 'stage handler exploded' })
  })

  it('rejects malformed arguments before registering a background job', async () => {
    const { jobs, started } = fakeJobRegistry()
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: fakeSearch, jobs: () => jobs })
    await expect(
      tool.execute(
        { manifestId: 'patent_disclosure_v1', input: 'x', priorArt: '{oops', run_in_background: true },
        exec,
      ),
    ).rejects.toThrow('priorArt 必须是 JSON 数组')
    expect(started).toHaveLength(0)
  })

  it('reports stage progress through the job handle as the run advances', async () => {
    const { jobs, hooks, progress } = fakeJobRegistry()
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: fakeSearch, jobs: () => jobs })
    await tool.execute(
      { manifestId: 'patent_disclosure_v1', input: 'technical disclosure', run_in_background: true },
      exec,
    )
    await hooks[0]!.done

    // 结算前 job_output 读不到环内容，进展只能经 updateProgress（job_list 的状态行）。
    expect(progress[0]).toMatch(/^1\/\d+ \S+$/)
    expect(progress.some(line => line.includes('review_gate'))).toBe(true)
  })

  it('refuses a second live background run for the same case and manifest', async () => {
    const temp = await createTempRoot()
    const { jobs, started } = fakeJobRegistry()
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: fakeSearch, jobs: () => jobs, cwd: temp })
    const args = {
      manifestId: 'patent_disclosure_v1',
      input: 'technical disclosure',
      caseId: 'CN2024-0001',
      run_in_background: true,
    }
    await tool.execute(args, exec)
    await expect(tool.execute(args, exec)).rejects.toThrow('已有一个后台运行')
    expect(started).toHaveLength(1)
  })

  it('refuses a second background run for the same case from another owner session', async () => {
    const temp = await createTempRoot()
    const { port, release } = gatedModel()
    const { jobs, started, hooks } = fakeJobRegistry()
    const tool = createPatentWorkflowRunTool({ model: port, search: fakeSearch, jobs: () => jobs, cwd: temp })
    const args = {
      manifestId: 'patent_disclosure_v1',
      input: 'technical disclosure',
      caseId: 'CN2024-OWNER',
      run_in_background: true,
    }
    await tool.execute(args, toolExec(true, undefined, 'sess-1'))
    await expect(tool.execute(args, toolExec(true, undefined, 'sess-2'))).rejects.toThrow(/在启动它的会话中运行/)
    expect(started).toHaveLength(1)
    release()
    await hooks[0]!.done
  })

  it('keeps live background run tracking per tool instance', async () => {
    const temp = await createTempRoot()
    const first = gatedModel()
    const second = gatedModel()
    const firstJobs = fakeJobRegistry()
    const secondJobs = fakeJobRegistry()
    const firstTool = createPatentWorkflowRunTool({ model: first.port, search: fakeSearch, jobs: () => firstJobs.jobs, cwd: temp })
    const secondTool = createPatentWorkflowRunTool({ model: second.port, search: fakeSearch, jobs: () => secondJobs.jobs, cwd: temp })
    const args = {
      manifestId: 'patent_disclosure_v1',
      input: 'technical disclosure',
      caseId: 'CN2024-INSTANCE',
      run_in_background: true,
    }
    await firstTool.execute(args, toolExec(true, undefined, 'sess-1'))
    const started = (await secondTool.execute(args, toolExec(true, undefined, 'sess-2'))) as PatentWorkflowRunOutput
    expect(started.background).toBe(true)
    expect(secondJobs.started).toHaveLength(1)
    first.release()
    second.release()
    await Promise.all([firstJobs.hooks[0]!.done, secondJobs.hooks[0]!.done])
  })

  it('refuses a new run while a previous job for the same case is stopping', async () => {
    const jobs: WorkflowRunJobRegistry = {
      list: () => [{
        id: JobId('patent-workflow-live'),
        kind: 'patent-workflow',
        label: 'patent_disclosure_v1 (CN2024-0009)',
        status: 'stopping',
        startedAt: 0,
        output: { total: 0, earliest: 0 },
      }],
      start: () => {
        throw new Error('must not start')
      },
    }
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: fakeSearch, jobs: () => jobs })
    await expect(tool.execute({
      manifestId: 'patent_disclosure_v1',
      input: 'technical disclosure',
      caseId: 'CN2024-0009',
      run_in_background: true,
    }, exec)).rejects.toThrow('已有一个后台运行')
  })

  it('treats a blank date as absent', async () => {
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: fakeSearch })
    const value = (await tool.execute({
      manifestId: 'patent_disclosure_v1',
      input: 'technical disclosure',
      filingDate: '   ',
      priorityDate: ' ',
    }, exec)) as PatentWorkflowRunOutput
    expect(value.ok).toBe(true)
  })

  it('starts the same case run again once the previous one settled', async () => {    const temp = await createTempRoot()
    const { jobs, started, hooks } = fakeJobRegistry()
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: fakeSearch, jobs: () => jobs, cwd: temp })
    const args = {
      manifestId: 'patent_disclosure_v1',
      input: 'technical disclosure',
      caseId: 'CN2024-0002',
      run_in_background: true,
    }
    await tool.execute(args, exec)
    await hooks[0]!.done
    await expect(tool.execute(args, exec)).resolves.toMatchObject({ jobId: 'patent-workflow-2' })
    expect(started).toHaveLength(2)
  })

  it('does not constrain background runs that write no case artifacts', async () => {
    const { jobs, started } = fakeJobRegistry()
    const tool = createPatentWorkflowRunTool({ model: fakeModel(), search: fakeSearch, jobs: () => jobs })
    const args = { manifestId: 'patent_disclosure_v1', input: 'technical disclosure', run_in_background: true }
    await tool.execute(args, exec)
    await tool.execute(args, exec)
    expect(started).toHaveLength(2)
  })

  it('run_in_background requires a job registry and rejects the graph path', async () => {
    const withoutJobs = createPatentWorkflowRunTool({ model: fakeModel(), search: fakeSearch })
    await expect(
      withoutJobs.execute({ manifestId: 'patent_disclosure_v1', input: 'x', run_in_background: true }, exec),
    ).rejects.toThrow('未启用后台任务')

    const { jobs } = fakeJobRegistry()
    const withJobs = createPatentWorkflowRunTool({ model: fakeModel(), search: fakeSearch, jobs: () => jobs })
    await expect(
      withJobs.execute({ graph: 'citation-check', input: 'x', run_in_background: true }, exec),
    ).rejects.toThrow('仅支持 manifest 路径')
  })

})
