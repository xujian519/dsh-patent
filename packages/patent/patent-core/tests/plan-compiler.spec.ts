import { expect, it } from 'vitest'

import {
  compilePlan,
  PlanCompilationError,
  type CompilePlanOptions,
  type GroundCoverage,
  type PlanSignal,
  type WorkflowManifest,
  type WorkflowStage,
} from '@deepseek-ai/dsh-patent-core'

const stage = (id: string, selection?: WorkflowStage['selection']): WorkflowStage => ({
  id,
  strategy: 'chain',
  description: `${id} 阶段`,
  ...(selection === undefined ? {} : { selection }),
})

const base = (overrides: Partial<WorkflowManifest> = {}): WorkflowManifest => ({
  id: 'plan-test',
  name: '计划测试',
  caseType: 'test',
  stages: [
    stage('parse'),
    stage('novelty', { kind: 'analysis', requiresGrounds: ['novelty'] }),
    stage('inventiveness', { kind: 'analysis', requiresGrounds: ['inventiveness'] }),
    {
      ...stage('citation-check', { kind: 'dependent', requiresStages: ['novelty', 'inventiveness'] }),
      atom: 'citation-check',
      params: { ref_text_keys: ['novelty', 'inventiveness'] },
    },
    {
      ...stage('draft'),
      consumes: ['parse', 'novelty', 'inventiveness'],
      params: { note: 'draft' },
    },
  ],
  ...overrides,
})

const coverage: Record<string, GroundCoverage> = {
  novelty: { analyzedBy: 'novelty' },
  inventiveness: { analyzedBy: 'inventiveness' },
  'claim-clarity': { handledBy: 'draft' },
  disclosure: { handledBy: 'deterministic' },
}

const signal = (...ids: string[]): PlanSignal => ({
  source: 'input',
  grounds: ids.map(id => ({ id, label: id, article: `法条-${id}`, negated: false, matched: id })),
})

const options = (mode: 'shadow' | 'enforce' = 'enforce'): CompilePlanOptions => ({
  mode,
  atomNames: new Set(['citation-check', 'approval-gate']),
  projections: new Set(),
})

const executedAll = ['parse', 'novelty', 'inventiveness', 'citation-check', 'draft']

it('只主张新颖性时跳过创造性并保留引用校验', () => {
  const plan = compilePlan(base(), signal('novelty'), coverage, options())

  expect(plan.selection.executed).toEqual(['parse', 'novelty', 'citation-check', 'draft'])
  expect(plan.selection.skipped).toEqual([
    {
      stageId: 'inventiveness',
      reasonCode: 'ground-not-asserted',
      groundIds: ['inventiveness'],
      detail: '未主张：inventiveness',
    },
  ])
  expect(plan.selection.fallback).toBe('none')
  expect(plan.selection.grounds).toEqual([
    { id: 'novelty', label: 'novelty', disposition: 'analyzed' },
  ])
  expect(plan.manifest.stages.find(item => item.id === 'citation-check')?.params).toEqual({
    ref_text_keys: ['novelty'],
  })
  expect(plan.manifest.stages.find(item => item.id === 'draft')?.consumes).toEqual(['parse', 'novelty'])
})

it('只主张形式理由时不留下空引用校验', () => {
  const plan = compilePlan(base(), signal('claim-clarity'), coverage, options())

  expect(plan.selection.executed).toEqual(['parse', 'draft'])
  expect(plan.selection.skipped.map(item => item.stageId)).toEqual([
    'novelty',
    'inventiveness',
    'citation-check',
  ])
  expect(plan.selection.skipped[2]?.reasonCode).toBe('no-executed-dependency')
  expect(plan.selection.grounds).toEqual([
    { id: 'claim-clarity', label: 'claim-clarity', disposition: 'handled-by-draft' },
  ])
  expect(plan.manifest.stages.find(item => item.id === 'draft')?.consumes).toEqual(['parse'])
})

it('混合理由只裁剪未主张的分析阶段', () => {
  const plan = compilePlan(base(), signal('novelty', 'claim-clarity'), coverage, options())

  expect(plan.selection.executed).toEqual(['parse', 'novelty', 'citation-check', 'draft'])
  expect(plan.selection.fallback).toBe('none')
  expect(plan.selection.grounds).toEqual([
    { id: 'novelty', label: 'novelty', disposition: 'analyzed' },
    { id: 'claim-clarity', label: 'claim-clarity', disposition: 'handled-by-draft' },
  ])
})

it('空信号回退全量', () => {
  const plan = compilePlan(base(), signal(), coverage, options())

  expect(plan.selection.fallback).toBe('empty-signal')
  expect(plan.selection.executed).toEqual(executedAll)
  expect(plan.selection.skipped).toEqual([])
})

it('未登记理由回退全量', () => {
  const plan = compilePlan(base(), signal('unknown-ground'), coverage, options())

  expect(plan.selection.fallback).toBe('all-unknown-ground')
  expect(plan.selection.executed).toEqual(executedAll)
  expect(plan.selection.grounds).toEqual([
    { id: 'unknown-ground', label: 'unknown-ground', disposition: 'unknown' },
  ])
})

it('全部否定视为空信号，并保留信号来源', () => {
  const negated: PlanSignal = {
    source: 'grounds_text',
    grounds: [
      { id: 'novelty', label: '新颖性', article: '专利法第22条第2款', negated: true, matched: '未主张新颖性' },
    ],
  }
  const plan = compilePlan(base(), negated, coverage, options())

  expect(plan.selection.fallback).toBe('empty-signal')
  expect(plan.selection.executed).toEqual(executedAll)
  expect(plan.selection.signalSource).toBe('grounds_text')
})

it('同一理由否定与肯定并存时按已主张处理，且不随顺序变化', () => {
  const negated = { id: 'novelty', label: '新颖性（否定）', article: '专利法第22条第2款', negated: true, matched: '未主张新颖性' }
  const asserted = { id: 'novelty', label: '新颖性', article: '专利法第22条第2款', negated: false, matched: '主张新颖性' }
  const clarity = { id: 'claim-clarity', label: '清楚性', article: '专利法第26条第4款', negated: false, matched: '清楚性' }
  const first = compilePlan(base(), { source: 'grounds_text', grounds: [negated, asserted, clarity] }, coverage, options())
  const second = compilePlan(base(), { source: 'grounds_text', grounds: [asserted, negated, clarity] }, coverage, options())
  for (const plan of [first, second]) {
    expect(plan.selection.executed).toEqual(['parse', 'novelty', 'citation-check', 'draft'])
    expect(plan.selection.fallback).toBe('none')
    expect(plan.selection.grounds).toEqual([
      { id: 'novelty', label: '新颖性', disposition: 'analyzed' },
      { id: 'claim-clarity', label: '清楚性', disposition: 'handled-by-draft' },
    ])
  }
  expect(first.selection.planId).toBe(second.selection.planId)
  expect(first.digest).not.toBe(compilePlan(base(), signal('novelty', 'claim-clarity'), coverage, options()).digest)
})

it('否定重复仍视为未主张；重复肯定只保留一条处置', () => {
  const negated = { id: 'novelty', label: '新颖性', article: '专利法第22条第2款', negated: true, matched: '未主张新颖性' }
  const allNegated = compilePlan(base(), { source: 'grounds_text', grounds: [negated, negated] }, coverage, options())
  expect(allNegated.selection.fallback).toBe('empty-signal')
  const asserted = { id: 'novelty', label: '新颖性', article: '专利法第22条第2款', negated: false, matched: '主张新颖性' }
  const duplicate = compilePlan(base(), { source: 'grounds_text', grounds: [asserted, asserted] }, coverage, options())
  expect(duplicate.selection.grounds).toEqual([{ id: 'novelty', label: '新颖性', disposition: 'analyzed' }])
})

it('shadow 只记录不生效，planId 与 enforce 相同', () => {
  const shadow = compilePlan(base(), signal('novelty'), coverage, options('shadow'))
  const enforce = compilePlan(base(), signal('novelty'), coverage, options('enforce'))

  expect(shadow.selection.applied).toBe(false)
  expect(enforce.selection.applied).toBe(true)
  expect(shadow.selection.planId).toBe(enforce.selection.planId)
})

it('同一输入两次编译得到相同 planId', () => {
  const first = compilePlan(base(), signal('novelty'), coverage, options())
  const second = compilePlan(base(), signal('novelty'), coverage, options())

  expect(first.selection.planId).toBe(second.selection.planId)
  expect(first.digest).toBe(second.digest)
})

it('只删除被跳过的阶段键，保留非阶段键', () => {
  const manifest = base({
    stages: [
      stage('parse'),
      stage('novelty', { kind: 'analysis', requiresGrounds: ['novelty'] }),
      stage('inventiveness', { kind: 'analysis', requiresGrounds: ['inventiveness'] }),
      {
        ...stage('approval'),
        atom: 'approval-gate',
        params: { review_context: '确认', review_keys: ['novelty', 'inventiveness', 'custom'] },
      },
    ],
  })

  const plan = compilePlan(manifest, signal('novelty'), coverage, options())

  expect(plan.manifest.stages.find(item => item.id === 'approval')?.params).toEqual({
    review_context: '确认',
    review_keys: ['novelty', 'custom'],
  })
})

it('compilePlan 不修改基础 manifest', () => {
  const manifest = base()
  const before = JSON.stringify(manifest)

  compilePlan(manifest, signal('novelty'), coverage, options())

  expect(JSON.stringify(manifest)).toBe(before)
})

it('analysis 缺少理由时编译失败', () => {
  const manifest = base({
    stages: [
      stage('parse'),
      stage('novelty', { kind: 'analysis', requiresGrounds: [] }),
    ],
  })

  expect(() => compilePlan(manifest, signal('novelty'), coverage, options())).toThrow(PlanCompilationError)
})

it('analysis 理由重复时编译失败', () => {
  const manifest = base({
    stages: [
      stage('parse'),
      stage('novelty', { kind: 'analysis', requiresGrounds: ['novelty', 'novelty'] }),
    ],
  })

  expect(() => compilePlan(manifest, signal('novelty'), coverage, options())).toThrow(PlanCompilationError)
})

it('dependent 指向非前序阶段时编译失败', () => {
  const manifest = base({
    stages: [
      stage('parse'),
      stage('check', { kind: 'dependent', requiresStages: ['novelty'] }),
      stage('novelty', { kind: 'analysis', requiresGrounds: ['novelty'] }),
    ],
  })

  expect(() => compilePlan(manifest, signal('novelty'), coverage, options())).toThrow(PlanCompilationError)
})

it('dependent 链式依赖时编译失败', () => {
  const manifest = base({
    stages: [
      stage('parse'),
      stage('first', { kind: 'dependent', requiresStages: ['parse'] }),
      stage('second', { kind: 'dependent', requiresStages: ['first'] }),
    ],
  })

  expect(() => compilePlan(manifest, signal('novelty'), coverage, options())).toThrow(PlanCompilationError)
})

it('consumes 被裁剪为空时编译失败', () => {
  const manifest = base({
    stages: [
      stage('parse'),
      stage('novelty', { kind: 'analysis', requiresGrounds: ['novelty'] }),
      { ...stage('draft'), consumes: ['novelty'] },
    ],
  })

  expect(() => compilePlan(manifest, signal('claim-clarity'), coverage, options()))
    .toThrow(/consumes 在计划编译后为空/)
})

it('执行 citation-check 但引用键被裁剪为空时编译失败', () => {
  const manifest = base({
    stages: [
      stage('parse'),
      stage('novelty', { kind: 'analysis', requiresGrounds: ['novelty'] }),
      stage('inventiveness', { kind: 'analysis', requiresGrounds: ['inventiveness'] }),
      {
        ...stage('citation-check', { kind: 'dependent', requiresStages: ['novelty'] }),
        atom: 'citation-check',
        params: { ref_text_keys: ['inventiveness'] },
      },
      stage('draft'),
    ],
  })

  expect(() => compilePlan(manifest, signal('novelty'), coverage, options()))
    .toThrow(/ref_text_keys 在计划编译后为空/)
})

it('重复理由只保留首条', () => {
  const duplicate: PlanSignal = {
    source: 'input',
    grounds: [
      { id: 'novelty', label: '首条新颖性', article: '法条-首', negated: false, matched: '首' },
      { id: 'novelty', label: '次条新颖性', article: '法条-次', negated: false, matched: '次' },
    ],
  }
  const plan = compilePlan(base(), duplicate, coverage, options())

  expect(plan.selection.grounds).toEqual([
    { id: 'novelty', label: '首条新颖性', disposition: 'analyzed' },
  ])
})

it('由确定性检查覆盖的理由记为 handled-by-deterministic', () => {
  const plan = compilePlan(base(), signal('disclosure'), coverage, options())

  expect(plan.selection.grounds).toEqual([
    { id: 'disclosure', label: 'disclosure', disposition: 'handled-by-deterministic' },
  ])
})

it('覆盖表指向未执行的分析阶段时记为 not-analyzed', () => {
  const plan = compilePlan(
    base(),
    signal('claim-clarity'),
    { ...coverage, 'claim-clarity': { analyzedBy: 'novelty' } },
    options(),
  )

  expect(plan.selection.grounds).toEqual([
    { id: 'claim-clarity', label: 'claim-clarity', disposition: 'not-analyzed' },
  ])
})

it('approval-gate 未声明 review_keys 时参数原样保留', () => {
  const manifest = base({
    stages: [
      stage('parse'),
      stage('novelty', { kind: 'analysis', requiresGrounds: ['novelty'] }),
      { ...stage('approval'), atom: 'approval-gate', params: { review_context: '确认' } },
    ],
  })

  const plan = compilePlan(manifest, signal('novelty'), coverage, options())

  expect(plan.manifest.stages.find(item => item.id === 'approval')?.params).toEqual({
    review_context: '确认',
  })
})

it('approval-gate 的 review_keys 不是字符串数组时编译失败', () => {
  const manifest = base({
    stages: [
      stage('parse'),
      { ...stage('approval'), atom: 'approval-gate', params: { review_keys: 'novelty' } },
    ],
  })

  expect(() => compilePlan(manifest, signal('novelty'), coverage, options()))
    .toThrow(/review_keys 必须是字符串数组/)
})

it('approval-gate 的 review_keys 含非字符串时编译失败', () => {
  const manifest = base({
    stages: [
      stage('parse'),
      { ...stage('approval'), atom: 'approval-gate', params: { review_keys: ['novelty', 1] } },
    ],
  })

  expect(() => compilePlan(manifest, signal('novelty'), coverage, options()))
    .toThrow(/review_keys 必须是字符串数组/)
})

it('citation-check 未声明 ref_text_keys 时参数原样保留', () => {
  const manifest = base({
    stages: [
      stage('parse'),
      stage('novelty', { kind: 'analysis', requiresGrounds: ['novelty'] }),
      {
        ...stage('citation-check', { kind: 'dependent', requiresStages: ['novelty'] }),
        atom: 'citation-check',
        params: {},
      },
      stage('draft'),
    ],
  })

  const plan = compilePlan(manifest, signal('novelty'), coverage, options())

  expect(plan.manifest.stages.find(item => item.id === 'citation-check')?.params).toEqual({})
})

it('所有分析阶段被跳过且无必经阶段时编译失败', () => {
  const manifest = base({
    stages: [
      stage('novelty', { kind: 'analysis', requiresGrounds: ['novelty'] }),
    ],
  })

  expect(() => compilePlan(manifest, signal('claim-clarity'), coverage, options()))
    .toThrow(/计划编译结果未通过 manifest 校验/)
})
