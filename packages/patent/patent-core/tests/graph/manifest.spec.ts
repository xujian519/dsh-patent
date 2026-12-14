import { expect, it } from 'vitest'
import { StageHandlerRegistry, manifestToGraph, registerBuiltinAtoms, type StageHandler, type StageProvider, type WorkflowManifest } from '@deepseek-ai/dsh-patent-core'
import { runStageHandler } from '../../src/graph/adapter.ts'
import { isDegraded } from '../../src/graph/degradation.ts'

registerBuiltinAtoms()

it('runStageHandler：普通错误重抛与无 provider', async () => {
  const throwing: StageHandler = {
    name: 'boom',
    category: 'extract',
    execute: async () => { throw new Error('inner') },
  }
  await expect(runStageHandler(throwing, {})).rejects.toThrow('inner')
  const ok: StageHandler = { name: 'ok', category: 'extract', execute: async () => ({ x: 1 }) }
  expect(await runStageHandler(ok, {})).toEqual({ x: 1 })
})

it('manifestToGraph：无 handler/executor 阶段降级 + executor-only', async () => {
  const manifest: WorkflowManifest = {
    id: 'm3', name: 'n', caseType: 'test',
    stages: [{ id: 's1', strategy: 'chain', description: '一' }],
  }
  const g = manifestToGraph(manifest)
  const r = await g.run({})
  expect(isDegraded(r.state, 's1')).toBe(true)
  expect(r.degraded).toEqual([
    { reason: 'node_failed', message: '阶段执行未产生输出：缺少 handler 与 executor', severity: 'critical' },
  ])
  expect(r.completed).toBe(true)

  const withExec: WorkflowManifest = {
    id: 'm4', name: 'n', caseType: 'test',
    stages: [{ id: 's1', strategy: 'chain', description: '一' }, { id: 's2', strategy: 'chain', description: '二' }],
  }
  const executor = async (stage: { id: string }): Promise<string> => `[${stage.id}] 完成`
  const g2 = manifestToGraph(withExec, { executor })
  const r2 = await g2.run({})
  expect(r2.state.s1).toBe('[s1] 完成')
  expect(r2.state.s2).toBe('[s2] 完成')
})

it('manifestToGraph：retry 缺省 maxRetries/rewindTo 并超限 fail-open', async () => {
  const manifest: WorkflowManifest = {
    id: 'm5', name: 'n', caseType: 'test',
    stages: [
      { id: 's1', strategy: 'chain', description: '一' },
      { id: 's2', strategy: 'chain', description: '二', retry: { whenOutputMatches: '重试' } },
      { id: 's3', strategy: 'chain', description: '三' },
    ],
  }
  let calls = 0
  const executor = async (stage: { id: string }): Promise<string> => {
    if (stage.id === 's2') {
      calls += 1
      return '需要重试'
    }
    return `[${stage.id}] 完成`
  }
  const g = manifestToGraph(manifest, { executor })
  const r = await g.run({})
  expect(calls).toBe(2) // 首跑 + 一次回退重跑
  expect(r.state.s2__retry_exhausted).toBe(true)
  expect(r.state.s3).toBe('[s3] 完成')
})

it('manifestToGraph：handler 主输出键字符串与非字符串', async () => {
  // merge 主输出 pfe_triples 为数组；draft-claims 主输出 claims_draft 为字符串。
  const manifest: WorkflowManifest = {
    id: 'm6', name: 'n', caseType: 'test',
    stages: [
      { id: 'm', strategy: 'chain', description: '融合', atom: 'merge' },
      { id: 'd', strategy: 'chain', description: '撰写', atom: 'draft-claims' },
    ],
  }
  const provider: StageProvider = {
    callLLM: async () => JSON.stringify({ claims: ['1. 一种装置'], notes: 'n' }),
  }
  const strategyState = {
    claim_strategy: JSON.stringify({
      invention_name: '装置',
      tech_domain: 'general',
      essential_features: [{ id: 'F1', text: '壳体', anchor: '壳体', anchor_reason: 'exact' }],
      optional_features: [],
      dependent_tree: [],
      prior_art_ref: null,
      prior_art_text: '',
    }),
  }
  const g = manifestToGraph(manifest, { provider })
  const r = await g.run({ problems: ['P1'], features: ['F1'], effects: [], ...strategyState })
  expect(JSON.parse(String(r.state.m))).toEqual([{ id: 'T1', problem: 'P1', features: ['F1'], effects: [] }])
  expect(String(r.state.d)).toContain('1. 一种装置')

  // deps.provider 缺省 → 节点上下文 provider 兜底（deps.provider ?? provider 路径 2）
  const gNoDeps = manifestToGraph(manifest)
  const rNoDeps = await gNoDeps.run(
    { problems: ['P1'], features: ['F1'], effects: [], ...strategyState },
    { provider },
  )
  expect(String(rNoDeps.state.d)).toContain('1. 一种装置')
})

it('manifestToGraph：approval-gate 主输出键缺失 → 中断暂停', async () => {
  const manifest: WorkflowManifest = {
    id: 'm7', name: 'n', caseType: 'test',
    stages: [{ id: 'gate', strategy: 'chain', description: '审批', atom: 'approval-gate' }],
  }
  const g = manifestToGraph(manifest)
  const r = await g.run({})
  expect(r.completed).toBe(false)
  expect(r.interrupted?.node).toBe('gate')
})

it('manifestToGraph：空 outputSchema 原子的主输出键缺省路径', async () => {
  const { AtomRegistry } = await import('@deepseek-ai/dsh-patent-core')
  const atoms = new AtomRegistry()
  atoms.register({ name: 'empty-out', description: 'd', category: 'search', inputSchema: [], outputSchema: [] })
  const handlers = new StageHandlerRegistry()
  handlers.register({ name: 'empty-out', category: 'search', execute: async () => ({ marker: 'x' }) })
  const manifest: WorkflowManifest = {
    id: 'm8', name: 'n', caseType: 'test',
    stages: [{ id: 's1', strategy: 'chain', description: '一', atom: 'empty-out' }],
  }
  const g = manifestToGraph(manifest, { handlers, atoms })
  const r = await g.run({})
  expect(r.state.marker).toBe('x')
  expect(r.state.s1).toBe('') // 主输出键缺失 → 输出兜底空串
})
