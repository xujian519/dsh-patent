import { expect, it } from 'vitest'

import {
  coverageForProgram,
  derivePlanSignal,
  resolvePlanProgram,
  type WorkflowManifest,
} from '@deepseek-ai/dsh-patent-core'
import { builtinPatentManifests, resolveWorkflowConfig } from '@deepseek-ai/dsh-patent-workflow'

const invalidation = builtinPatentManifests.find(manifest => manifest.id === 'patent_invalidation_v1')
const reexamination = builtinPatentManifests.find(manifest => manifest.id === 'patent_reexamination_v1')
if (invalidation === undefined || reexamination === undefined) {
  throw new Error('内置无效/复审 manifest 缺失')
}

it('覆盖表穷尽，且只把新颖性/创造性映射到分析阶段', () => {
  const table = coverageForProgram('invalidation')

  expect(table['novelty']).toEqual({ analyzedBy: 'novelty' })
  expect(table['inventiveness']).toEqual({ analyzedBy: 'inventiveness' })
  expect(table['claim-clarity']).toEqual({ handledBy: 'draft' })
  expect(Object.keys(table).sort()).toEqual([
    'amendment',
    'claim-clarity',
    'disclosure',
    'divisional-amendment',
    'double-patenting',
    'inventiveness',
    'necessary-features',
    'novelty',
    'subject-matter-art2',
    'subject-matter-art25',
    'subject-matter-art5',
    'utility',
  ])
  expect(Object.keys(coverageForProgram('reexamination')).sort()).toEqual([
    'amendment',
    'claim-clarity',
    'disclosure',
    'inventiveness',
    'novelty',
    'utility-model-subject-matter',
  ])
  expect(Object.keys(coverageForProgram('design')).sort()).toEqual([
    'conflicting-application',
    'not-prior-design',
    'prior-right-conflict',
  ])
})

it('从无效请求书识别新颖性信号', () => {
  const signal = derivePlanSignal(
    'invalidation',
    '请求人主张权利要求1不具备新颖性（专利法第22条第2款），提交对比文件D1。',
    'input',
  )

  expect(signal.source).toBe('input')
  expect(signal.grounds.map(ground => ground.id)).toContain('novelty')
  expect(signal.grounds.find(ground => ground.id === 'novelty')?.negated).toBe(false)
})

it('复审识别创造性信号', () => {
  const signal = derivePlanSignal(
    'reexamination',
    '驳回理由：权利要求不具备创造性（专利法第22条第3款）。',
    'input',
  )

  expect(signal.grounds.map(ground => ground.id)).toContain('inventiveness')
})

it('外观设计无效识别理由', () => {
  const manifest = {
    id: 'design-test',
    name: '外观设计测试',
    caseType: 'design',
    stages: [
      {
        id: 'grounds',
        strategy: 'chain',
        description: '理由识别',
        atom: 'grounds',
        params: { ground_program: 'design' },
      },
    ],
  } satisfies WorkflowManifest

  expect(resolvePlanProgram(manifest)).toBe('design')
  const signal = derivePlanSignal('design', '涉案专利与在先设计相同（专利法第23条第1款）。', 'grounds_text')

  expect(signal.source).toBe('grounds_text')
  expect(signal.grounds.map(ground => ground.id)).toContain('not-prior-design')
})

it('没有理由识别阶段的 manifest 不产生程序类型', () => {
  const novelty = builtinPatentManifests.find(manifest => manifest.id === 'patent_novelty_v1')
  if (novelty === undefined) throw new Error('patent_novelty_v1 缺失')

  expect(resolvePlanProgram(novelty)).toBeUndefined()
})

it('计划编译配置缺省关闭', () => {
  expect(resolveWorkflowConfig().planCompilation).toBe('off')
  expect(resolveWorkflowConfig({ planCompilation: 'shadow' }).planCompilation).toBe('shadow')
  expect(resolveWorkflowConfig({ planCompilation: 'enforce' }).planCompilation).toBe('enforce')
})

it('无效/复审 manifest 标注了分析与依赖阶段', () => {
  for (const manifest of [invalidation, reexamination]) {
    expect(manifest.stages.find(stage => stage.id === 'novelty')?.selection).toEqual({
      kind: 'analysis',
      requiresGrounds: ['novelty'],
    })
    expect(manifest.stages.find(stage => stage.id === 'inventiveness')?.selection).toEqual({
      kind: 'analysis',
      requiresGrounds: ['inventiveness'],
    })
    expect(manifest.stages.find(stage => stage.id === 'citation-check')?.selection).toEqual({
      kind: 'dependent',
      requiresStages: ['novelty', 'inventiveness'],
    })
  }
})
