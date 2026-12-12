import { afterEach, describe, expect, it } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  makePlanId,
  validateWorkflowManifest,
  type PlanSelection,
  type WorkflowRunResult,
} from '@deepseek-ai/dsh-patent-core'
import { builtinPatentManifests } from '@deepseek-ai/dsh-patent-workflow'
import { CONSUME_PROJECTION_KEYS } from '../src/tool/internal/consume-projections.ts'
import {
  buildWorkflowProvider,
  resolveRunPersistTarget,
  resolveWorkflowRunsDir,
  stageFlagAndPreview,
  writeRunArtifacts,
} from '../src/tool/internal/workflow-helpers.ts'

let temp: string | undefined

afterEach(async () => {
  if (temp !== undefined) {
    await rm(temp, { recursive: true, force: true })
    temp = undefined
  }
})

describe('workflow-helpers', () => {
  it('copies writingSkillsForStage onto the assembled provider', () => {
    const writingSkillsForStage = (): string | undefined => 'skills'
    const provider = buildWorkflowProvider({
      model: { stream: async function* () { yield { type: 'done' } } },
      writingSkillsForStage,
    })
    expect(provider?.writingSkillsForStage).toBe(writingSkillsForStage)
  })

  it('prefers an injected search over the late-bound provider', () => {
    const search = async (): Promise<never[]> => []
    const provider = buildWorkflowProvider({
      model: { stream: async function* () { yield { type: 'done' } } },
      search,
      searchProvider: () => {
        throw new Error('the injected search must win')
      },
    })
    expect(provider?.search).toBe(search)
  })

  it('reads the late-bound search provider when no search is injected', () => {
    const search = async (): Promise<never[]> => []
    const provider = buildWorkflowProvider({
      model: { stream: async function* () { yield { type: 'done' } } },
      searchProvider: () => search,
    })
    expect(provider?.search).toBe(search)
  })

  it('resolves absolute and path-like case ids only when paths are allowed', () => {
    const cwd = '/base'
    expect(resolveWorkflowRunsDir('/abs/case', cwd, undefined, true)).toBe('/abs/case/workflow-runs')
    expect(resolveWorkflowRunsDir('a/b/case', cwd, undefined, true)).toBe('/base/a/b/case/workflow-runs')
    // 工作根已配置时开关同样生效：路径形式按原样解析，不再被单段约束拒绝。
    expect(resolveWorkflowRunsDir('/abs/case', cwd, 'cases', true)).toBe('/abs/case/workflow-runs')
    expect(resolveWorkflowRunsDir('a/b/case', cwd, 'cases', true)).toBe('/base/a/b/case/workflow-runs')
    expect(resolveWorkflowRunsDir('plain', cwd, undefined, true)).toBe('/base/data/cases/plain/workflow-runs')
    expect(resolveWorkflowRunsDir('plain', cwd)).toBe('/base/data/cases/plain/workflow-runs')
    const absolute = resolveRunPersistTarget('/abs/case', 'patent_novelty_v1', cwd, undefined, undefined, true)
    expect(absolute?.runId).toBe('case__patent_novelty_v1')
    const pathLike = resolveRunPersistTarget('a/b/case', 'patent_novelty_v1', cwd, undefined, undefined, true)
    expect(pathLike?.runId).toBe('case__patent_novelty_v1')
    expect(resolveRunPersistTarget(undefined, 'm', cwd)).toBeUndefined()
  })

  it('rejects absolute and path-like case ids by default', () => {
    const cwd = '/base'
    for (const escaping of ['/abs/case', 'a/b/case', '../escape']) {
      expect(() => resolveWorkflowRunsDir(escaping, cwd)).toThrow(/案号/)
    }
  })

  it('confines the case id to the work root and rejects path escapes', () => {
    const cwd = '/base'
    expect(resolveWorkflowRunsDir('plain', cwd, './cases')).toBe('/base/cases/plain/workflow-runs')
    expect(resolveRunPersistTarget('plain', 'patent_novelty_v1', cwd, undefined, 'cases')?.caseDir)
      .toBe('/base/cases/plain')
    // 工作根允许绝对路径：绝对根不能被拼到 cwd 下。
    expect(resolveWorkflowRunsDir('plain', cwd, '/abs/cases')).toBe('/abs/cases/plain/workflow-runs')
    // 工作根下的案号必须是单段目录名：`..`、分隔符与绝对路径都会把制品写到案卷根之外。
    for (const escaping of ['../escape', 'a/b', '/abs/case', '..\\escape']) {
      expect(() => resolveWorkflowRunsDir(escaping, cwd, 'cases')).toThrow(/案号/)
    }
  })

  it('reports a persist failure instead of throwing', async () => {
    temp = await mkdtemp(join(tmpdir(), 'dsh-patent-wf-'))
    const target = {
      runsDir: temp,
      outputsDir: join(temp, 'outputs'),
      caseDir: temp,
      runId: 'case__patent_novelty_v1',
    }
    const manifest = builtinPatentManifests.find(m => m.id === 'patent_novelty_v1')
    if (manifest === undefined) throw new Error('manifest missing')
    const result: WorkflowRunResult = {
      manifestId: 'patent_novelty_v1',
      caseType: 'novelty_search',
      summary: 's',
      completed: true,
      stages: [],
      degradedSteps: [],
    }
    const note = await writeRunArtifacts(target, manifest, result)
    expect(note).toContain('持久化:')

    // runsDir pointing at a regular file makes the atomic write fail → the catch path.
    const filePath = join(temp, 'blocker')
    const { writeFile: wf } = await import('node:fs/promises')
    await wf(filePath, 'x')
    const failed = await writeRunArtifacts({ runsDir: filePath, outputsDir: join(temp, 'outputs'), caseDir: temp, runId: 'x' }, manifest, result)
    expect(failed).toContain('持久化失败:')
  })

  it('writes the compiled plan selection into the case outputs directory', async () => {
    temp = await mkdtemp(join(tmpdir(), 'dsh-patent-wf-'))
    const manifest = builtinPatentManifests.find(m => m.id === 'patent_novelty_v1')
    if (manifest === undefined) throw new Error('manifest missing')
    const result: WorkflowRunResult = {
      manifestId: 'patent_novelty_v1',
      caseType: 'novelty_search',
      summary: 's',
      completed: true,
      stages: [],
      degradedSteps: [],
    }
    const plan: PlanSelection = {
      planId: makePlanId('patent_novelty_v1', 'abcdef1234567890'),
      baseManifestId: 'patent_novelty_v1',
      mode: 'shadow',
      applied: false,
      executed: ['extract'],
      skipped: [],
      grounds: [],
      fallback: 'none',
      signalSource: 'input',
      signalDigest: 'abcdef1234567890',
    }
    const target = { runsDir: join(temp, 'workflow-runs'), outputsDir: join(temp, 'outputs'), caseDir: temp, runId: 'case__patent_novelty_v1' }

    const note = await writeRunArtifacts(target, manifest, result, plan)

    expect(note).toContain('plan-selection.json')
    const written = JSON.parse(await readFile(join(temp, 'outputs', 'plan-selection.json'), 'utf8')) as Record<string, unknown>
    expect(written['planId']).toBe(plan.planId)
    expect(written['mode']).toBe('shadow')
  })

  it('formats stage flags and previews', () => {
    expect(stageFlagAndPreview({ stageId: 's', strategy: 'chain', output: '', degraded: false, retries: 0 })).toEqual({ flag: '✅', preview: '(无输出)' })
    expect(stageFlagAndPreview({ stageId: 's', strategy: 'chain', output: '短', degraded: true, retries: 0 })).toEqual({ flag: '⚠️ 降级', preview: '短' })
    const long = stageFlagAndPreview({ stageId: 's', strategy: 'chain', output: '长'.repeat(90), degraded: false, retries: 0 })
    expect(long.preview).toBe(`${'长'.repeat(80)}…（截断，完整内容见 run 记录）`)
  })

  it('atom 阶段的预览上限宽于 executor 阶段（原子输出模型无处可读，需完整呈现）', () => {
    const output = `${'补'.repeat(120)}{"outcome":"not-covered"}`
    const executor = stageFlagAndPreview({ stageId: 's', strategy: 'chain', output, degraded: false, retries: 0 })
    const atom = stageFlagAndPreview({ stageId: 's', strategy: 'chain', atom: 'coverage', output, degraded: false, retries: 0 })
    expect(executor.preview).not.toContain('outcome')
    expect(atom.preview).toContain('outcome')
    expect(atom.preview).not.toContain('截断')
    const huge = stageFlagAndPreview({ stageId: 's', strategy: 'chain', atom: 'coverage', output: 'x'.repeat(2500), degraded: false, retries: 0 })
    expect(huge.preview).toBe(`${'x'.repeat(2000)}…（截断，完整内容见 run 记录）`)
  })
})

describe('consumes 投影名册', () => {
  it('内置 manifest 用到的投影全部已注册（manifest 层 fail-loud 名册与运行期注册表一致）', () => {
    for (const manifest of builtinPatentManifests) {
      expect(() => { validateWorkflowManifest(manifest, { projections: CONSUME_PROJECTION_KEYS }) })
        .not.toThrow()
    }
  })

  it('答复链的 draft 只取解析摘要与对照表结论行，不再全文注入两份结构化产出', () => {
    const draft = builtinPatentManifests
      .find(manifest => manifest.id === 'patent_oa_response_v1')
      ?.stages.find(stage => stage.id === 'draft')
    expect(draft?.consumes).toContain('parse#oa-summary')
    expect(draft?.consumes).toContain('claim-chart#rows')
    // 全文形态不该同时留着：同一份产出注入两遍既重复又抵消投影的意义。
    expect(draft?.consumes).not.toContain('parse')
    expect(draft?.consumes).not.toContain('claim-chart')
  })
})
