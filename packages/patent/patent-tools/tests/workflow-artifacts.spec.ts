import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  APPROVAL_GRANTED_KEY,
  AtomRegistry,
  InterruptStageError,
  StageHandlerRegistry,
  type StageHandler,
  type WorkflowManifest,
  type WorkflowStage,
} from '@deepseek-ai/dsh-patent-core'
import { listArtifacts } from '@deepseek-ai/dsh-patent-workflow/artifacts'
import { runWorkflowWithPersist } from '../src/tool/internal/workflow-helpers.ts'

let caseDir: string | undefined

afterEach(async () => {
  if (caseDir !== undefined) {
    await rm(caseDir, { recursive: true, force: true })
    caseDir = undefined
  }
})

async function makeCase(): Promise<string> {
  caseDir = await mkdtemp(join(tmpdir(), 'dsh-wf-artifacts-'))
  return caseDir
}

const executor = async (stage: WorkflowStage): Promise<string> => `[${stage.id}] 完成`

function artifactManifest(stages: WorkflowStage[] = [{ id: 'draft_claims', strategy: 'chain', description: 'draft claims', atom: 'draft-claims' }]): WorkflowManifest {
  return { id: 'artifact-test', name: 'artifact-test', caseType: 'test', stages }
}

function registries(): { atoms: AtomRegistry; handlers: StageHandlerRegistry } {
  const atoms = new AtomRegistry()
  atoms.register({ name: 'draft-claims', description: 'test draft-claims', category: 'extract', inputSchema: [], outputSchema: ['claims_draft'] })
  atoms.register({ name: 'approval-gate', description: 'test approval-gate', category: 'gate', inputSchema: [], outputSchema: [] })
  const handlers = new StageHandlerRegistry()
  handlers.register({
    name: 'draft-claims',
    category: 'extract',
    execute: async () => ({ claims_draft: '权利要求 1' }),
  })
  return { atoms, handlers }
}

const gateHandler: StageHandler = {
  name: 'approval-gate',
  category: 'gate',
  execute: async ({ state }) => {
    if (state[APPROVAL_GRANTED_KEY] === true) return {}
    throw new InterruptStageError('approval-gate', '等待人工确认', {})
  },
}

describe('runWorkflowWithPersist — artifact collection', () => {
  it('collects the named artifact into the case-level store', async () => {
    const dir = await makeCase()
    const { atoms, handlers } = registries()
    const run = await runWorkflowWithPersist(artifactManifest(), { input: 'x' }, executor, {
      handlers,
      atoms,
      provider: {},
      caseId: dir,
      allowCasePath: true,
      cwd: dir,
    })
    expect(run.result.completed).toBe(true)
    const [meta] = await listArtifacts(dir)
    expect(meta).toMatchObject({
      name: 'claims_draft',
      stageId: 'draft_claims',
      manifestId: 'artifact-test',
    })
  })

  it('does not write artifacts without a case id', async () => {
    const dir = await makeCase()
    const { atoms, handlers } = registries()
    const run = await runWorkflowWithPersist(artifactManifest(), { input: 'x' }, executor, {
      handlers,
      atoms,
      provider: {},
      caseId: undefined,
      cwd: dir,
    })
    expect(run.persistTarget).toBeUndefined()
    await expect(listArtifacts(dir)).resolves.toEqual([])
  })

  it('merges a collector write failure into result.warnings', async () => {
    const dir = await makeCase()
    await writeFile(join(dir, 'artifacts'), 'blocker')
    const { atoms, handlers } = registries()
    const run = await runWorkflowWithPersist(artifactManifest(), { input: 'x' }, executor, {
      handlers,
      atoms,
      provider: {},
      caseId: dir,
      allowCasePath: true,
      cwd: dir,
    })
    expect(run.result.completed).toBe(true)
    expect(run.result.warnings).toHaveLength(1)
    expect(run.result.warnings?.[0]).toContain('claims_draft 写入失败')
  })

  it('skips the artifact flush without a case id even with a custom runner', async () => {
    const dir = await makeCase()
    const { atoms, handlers } = registries()
    const run = await runWorkflowWithPersist(artifactManifest(), { input: 'x' }, executor, {
      handlers,
      atoms,
      provider: {},
      caseId: undefined,
      cwd: dir,
      run: async () => ({
        manifestId: 'artifact-test',
        caseType: 'test',
        completed: true,
        stages: [],
        degradedSteps: [],
        summary: '',
      }),
    })
    expect(run.persistTarget).toBeUndefined()
    expect(run.result.warnings).toBeUndefined()
  })

  it('appends collector warnings to warnings a custom runner already returned', async () => {
    const dir = await makeCase()
    await writeFile(join(dir, 'artifacts'), 'blocker')
    const { atoms, handlers } = registries()
    const run = await runWorkflowWithPersist(artifactManifest(), { input: 'x' }, executor, {
      handlers,
      atoms,
      provider: {},
      caseId: dir,
      allowCasePath: true,
      cwd: dir,
      run: async (_manifest, _ctx, _executor, options) => {
        options.onStageOutput?.('draft_claims', { claims_draft: '权利要求 1' })
        return {
          manifestId: 'artifact-test',
          caseType: 'test',
          completed: true,
          stages: [],
          degradedSteps: [],
          summary: '',
          warnings: ['existing'],
        }
      },
    })
    expect(run.result.warnings?.[0]).toBe('existing')
    expect(run.result.warnings?.[1]).toContain('claims_draft 写入失败')
  })

  it('persists and resumes a run whose case directory name is Chinese', async () => {
    const root = await makeCase()
    const dir = join(root, '2026-UM-006_有机肥发酵尾气冷凝回收装置')
    await mkdir(dir)
    const { atoms, handlers } = registries()
    handlers.register(gateHandler)
    const manifest = artifactManifest([
      { id: 'draft_claims', strategy: 'chain', description: 'draft claims', atom: 'draft-claims' },
      { id: 'gate', strategy: 'chain', description: 'approval gate', atom: 'approval-gate' },
    ])

    const first = await runWorkflowWithPersist(manifest, { input: 'x' }, executor, {
      handlers,
      atoms,
      provider: {},
      caseId: dir,
      cwd: dir,
      allowCasePath: true,
    })
    expect(first.result.persistWarning).toBeUndefined()
    expect(first.persistTarget?.runId).toBe('2026-UM-006_有机肥发酵尾气冷凝回收装置__artifact-test')
    const runsDir = join(dir, 'workflow-runs')
    expect(await readdir(runsDir)).toContain(`${first.persistTarget?.runId}.json`)

    const second = await runWorkflowWithPersist(manifest, { input: 'x' }, executor, {
      handlers,
      atoms,
      provider: {},
      caseId: dir,
      cwd: dir,
      allowCasePath: true,
      approvalGrants: ['gate'],
    })
    expect(second.result.persistWarning).toBeUndefined()
    expect(second.resume?.fromRunId).toBe(first.persistTarget?.runId)
    expect(second.result.completed).toBe(true)
  })

  it('backfills skipped artifacts when resuming an interrupted run', async () => {
    const dir = await makeCase()
    const { atoms, handlers } = registries()
    handlers.register(gateHandler)
    const manifest = artifactManifest([
      { id: 'draft_claims', strategy: 'chain', description: 'draft claims', atom: 'draft-claims' },
      { id: 'gate', strategy: 'chain', description: 'approval gate', atom: 'approval-gate' },
    ])

    const first = await runWorkflowWithPersist(manifest, { input: 'x' }, executor, {
      handlers,
      atoms,
      provider: {},
      caseId: dir,
      allowCasePath: true,
      cwd: dir,
    })
    expect(first.result.interrupted?.stageId).toBe('gate')
    expect((await listArtifacts(dir)).map(meta => meta.name)).toEqual(['claims_draft'])

    await rm(join(dir, 'artifacts'), { recursive: true, force: true })
    const second = await runWorkflowWithPersist(manifest, { input: 'x' }, executor, {
      handlers,
      atoms,
      provider: {},
      caseId: dir,
      allowCasePath: true,
      cwd: dir,
      approvalGrants: ['gate'],
    })
    expect(second.result.completed).toBe(true)
    expect(second.resume?.fromRunId).toBe(first.persistTarget?.runId)
    const [meta] = await listArtifacts(dir)
    expect(meta).toMatchObject({
      name: 'claims_draft',
      recoveredFromRun: first.persistTarget?.runId,
    })
  })
})
