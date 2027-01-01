import { expect, it } from 'vitest'
import {
  compileSignal,
  signalMatches,
  validateWorkflowManifest,
  type WorkflowManifest,
} from '@deepseek-ai/dsh-patent-core'
import { MAX_WORKFLOW_RETRIES } from '../src/workflow/types.ts'

const validStage = (id: string): WorkflowManifest['stages'][number] =>
  ({ id, strategy: 'chain', description: '阶段' })

it('validateWorkflowManifest：各非法分支抛 WorkflowError', () => {
  const base = (): WorkflowManifest => ({ id: 'm', name: 'n', caseType: 'test', stages: [validStage('s1')] })
  const throws = (manifest: WorkflowManifest, matcher: RegExp): void => {
    expect(() => { validateWorkflowManifest(manifest) }).toThrow(matcher)
  }
  throws({ ...base(), id: '  ' }, /manifest.id/)
  throws({ ...base(), name: '' }, /manifest.name/)
  throws({ ...base(), caseType: '' }, /manifest.caseType/)
  throws({ ...base(), stages: [] }, /至少包含一个阶段/)
  throws({ ...base(), stages: [{ id: 's1', strategy: 'bogus' as never, description: 'd' }] }, /未知策略/)
  expect(() => { validateWorkflowManifest({ ...base(), stages: [{ id: 's1', strategy: 'react', description: 'd' }] }) })
    .not.toThrow()
  throws({ ...base(), stages: [validStage(' ')] }, /stage.id/)
  throws({ ...base(), stages: [validStage('s1'), validStage('s1')] }, /重复的阶段/)
  throws({ ...base(), stages: [{ id: 's1', strategy: 'chain', description: '  ' }] }, /缺少描述/)
  throws({ ...base(), stages: [{ id: 's1', strategy: 'chain', description: 'd', atom: ' ' }] }, /atom/)
  throws({ ...base(), stages: [{ id: 's1', strategy: 'chain', description: 'd', guidance: ' ' }] }, /guidance/)
  expect(() => {
    validateWorkflowManifest({ ...base(), stages: [{ id: 's1', strategy: 'chain', description: 'd', guidance: '三步法边界条件' }] })
  }).not.toThrow()
  expect(() => {
    validateWorkflowManifest({
      ...base(),
      stages: [{ id: 's1', strategy: 'chain', description: 'd', atom: 'some-atom' }],
    }, { atomNames: new Set(['other-atom']) })
  }).toThrow(/未知 atom/)
  throws({ ...base(), stages: [{ id: 's1', strategy: 'chain', description: 'd', retry: { whenOutputMatches: ' ' } }] }, /whenOutputMatches 不能为空/)
  throws({ ...base(), stages: [{ id: 's1', strategy: 'chain', description: 'd', retry: {} }] }, /必须声明 whenOutputMatches 或 whenRevisionRequested/)
  throws({ ...base(), stages: [{ id: 's1', strategy: 'chain', description: 'd', retry: { whenOutputMatches: '[' } }] }, /非法正则/)
  for (const pattern of ['^(a+)+$', '(a*)*', '(a|aa)+', '(?:a+)+', '(a{2,})+']) {
    throws({ ...base(), stages: [{ id: 's1', strategy: 'chain', description: 'd', retry: { whenOutputMatches: pattern } }] }, /灾难性回溯/)
  }
  expect(() => {
    validateWorkflowManifest({ ...base(), stages: [{ id: 's1', strategy: 'chain', description: 'd', retry: { whenOutputMatches: '^(回退|重试|修订)$' } }] })
  }).not.toThrow()
  expect(() => {
    validateWorkflowManifest({ ...base(), stages: [{ id: 's1', strategy: 'chain', description: 'd', retry: { whenOutputMatches: '(a){2}' } }] })
  }).not.toThrow()
  throws({ ...base(), stages: [{ id: 's1', strategy: 'chain', description: 'd', retry: { whenOutputMatches: 'x', rewindTo: 'ghost' } }] }, /不存在的阶段/)
  throws({ ...base(), stages: [{ id: 's1', strategy: 'chain', description: 'd', retry: { whenOutputMatches: 'x', rewindTo: 's1' } }] }, /不能指向自身/)
  throws({ ...base(), stages: [{ id: 's1', strategy: 'chain', description: 'd', retry: { whenOutputMatches: 'x', maxRetries: -1 } }] }, /maxRetries/)
  for (const invalid of [Number.NaN, 1.5, '2' as never]) {
    throws({ ...base(), stages: [{ id: 's1', strategy: 'chain', description: 'd', retry: { whenOutputMatches: 'x', maxRetries: invalid } }] }, /retry.maxRetries 必须为非负整数/)
  }
  expect(() => {
    validateWorkflowManifest({ ...base(), validation: { maxRetries: 0 } })
  }).not.toThrow()
  for (const invalid of [-1, Number.NaN, 1.5, '2' as never]) {
    throws({ ...base(), validation: { maxRetries: invalid } }, /validation.maxRetries 必须为非负整数/)
  }
  for (const field of ['validation', 'stage'] as const) {
    const manifest = (maxRetries: number): WorkflowManifest => field === 'validation'
      ? { ...base(), validation: { maxRetries } }
      : { ...base(), stages: [{ id: 's1', strategy: 'chain', description: '阶段', retry: { whenOutputMatches: 'x', maxRetries } }] }
    expect(() => { validateWorkflowManifest(manifest(MAX_WORKFLOW_RETRIES)) }).not.toThrow()
    for (const invalid of [MAX_WORKFLOW_RETRIES + 1, 1e20, Number.MAX_SAFE_INTEGER + 1]) {
      throws(manifest(invalid), new RegExp(`${field === 'validation' ? 'validation' : 'retry'}\\.maxRetries 必须为 0 到 ${String(MAX_WORKFLOW_RETRIES)} 之间的安全整数`))
    }
  }
  // consumes：只能引用已出现过的前序阶段，且不得为空数组或含重复项。
  throws({ ...base(), stages: [{ id: 's1', strategy: 'chain', description: 'd', consumes: [] }] }, /consumes 不能为空数组/)
  throws({ ...base(), stages: [{ id: 's1', strategy: 'chain', description: 'd', consumes: ['ghost'] }] }, /不存在或非前序/)
  throws({
    ...base(),
    stages: [
      { id: 's1', strategy: 'chain', description: 'd' },
      { id: 's2', strategy: 'chain', description: 'd', consumes: ['s2'] },
    ],
  }, /不存在或非前序/)
  throws({
    ...base(),
    stages: [
      { id: 's1', strategy: 'chain', description: 'd' },
      { id: 's2', strategy: 'chain', description: 'd', consumes: ['s1', 's1'] },
    ],
  }, /consumes 有重复/)
  expect(() => {
    validateWorkflowManifest({
      ...base(),
      stages: [
        { id: 's1', strategy: 'chain', description: 'd' },
        { id: 's2', strategy: 'chain', description: 'd', consumes: ['s1'] },
      ],
    })
  }).not.toThrow()
  expect(() => { validateWorkflowManifest(base()) }).not.toThrow()
})

it('validateWorkflowManifest：先命中的校验决定诊断', () => {
  const base = (): WorkflowManifest => ({ id: 'm', name: 'n', caseType: 'test', stages: [validStage('s1')] })
  const messageOf = (manifest: WorkflowManifest): string => {
    try {
      validateWorkflowManifest(manifest)
    } catch (error) {
      return (error as Error).message
    }
    throw new Error('expected WorkflowError')
  }

  // manifest 头部按声明顺序：id 先于 name，guidelineRevision 先于阶段数组。
  expect(messageOf({ ...base(), id: ' ', name: '' })).toMatch(/manifest\.id/)
  expect(messageOf({ ...base(), id: ' ', name: '' })).not.toMatch(/manifest\.name/)
  expect(messageOf({ ...base(), guidelineRevision: ' ', stages: [] })).toMatch(/guidelineRevision 不能为空字符串/)
  expect(messageOf({ ...base(), guidelineRevision: ' ', stages: [] })).not.toMatch(/至少包含一个阶段/)
  // 阶段基础校验先于策略：第二个阶段重复 id 时先报重复，而不是先报未知策略。
  const duplicate = messageOf({
    ...base(),
    stages: [validStage('s1'), { id: 's1', strategy: 'bogus' as never, description: 'd' }],
  })
  expect(duplicate).toMatch(/重复的阶段/)
  expect(duplicate).not.toMatch(/未知策略/)
  // 同一阶段内 consumes 先于 retry。
  const consumesFirst = messageOf({
    ...base(),
    stages: [
      validStage('s1'),
      { id: 's2', strategy: 'chain', description: 'd', consumes: ['ghost'], retry: {} },
    ],
  })
  expect(consumesFirst).toMatch(/不存在或非前序/)
  expect(consumesFirst).not.toMatch(/必须声明 whenOutputMatches/)
  // retry 内部先校验正则，再校验回退目标。
  const regexFirst = messageOf({
    ...base(),
    stages: [{ id: 's1', strategy: 'chain', description: 'd', retry: { whenOutputMatches: '[', rewindTo: 'ghost' } }],
  })
  expect(regexFirst).toMatch(/非法正则/)
  expect(regexFirst).not.toMatch(/不存在的阶段/)
})

it('validateWorkflowManifest：consumes 的投影语法与投影名册', () => {
  const manifest = (...consumes: string[]): WorkflowManifest => ({
    id: 'm',
    name: 'n',
    caseType: 'test',
    stages: [
      { id: 's1', strategy: 'chain', description: 'd' },
      { id: 's2', strategy: 'chain', description: 'd', consumes },
    ],
  })
  // 投影形态本身合法。
  expect(() => { validateWorkflowManifest(manifest('s1#rows')) }).not.toThrow()
  expect(() => { validateWorkflowManifest(manifest('s1#rows'), { projections: new Set(['s1#rows']) }) }).not.toThrow()
  // 缺阶段 id / 缺投影名。
  expect(() => { validateWorkflowManifest(manifest('#rows')) }).toThrow(/缺少阶段 id/)
  expect(() => { validateWorkflowManifest(manifest('s1#')) }).toThrow(/缺少投影名/)
  expect(() => { validateWorkflowManifest(manifest('s1#  ')) }).toThrow(/缺少投影名/)
  // 同一阶段取两遍（带不带投影都算）是重复。
  expect(() => { validateWorkflowManifest(manifest('s1', 's1#rows')) }).toThrow(/consumes 有重复/)
  // 投影键未注册：给了名册就 fail-loud，没给就只管语法。
  expect(() => { validateWorkflowManifest(manifest('s1#rows'), { projections: new Set(['s1#cells']) }) })
    .toThrow(/未注册的投影/)
  // 阶段 id 里带 # 会让 consumes 的投影拆分错位，直接拒。
  expect(() => {
    validateWorkflowManifest({ id: 'm', name: 'n', caseType: 'test', stages: [{ id: 's#1', strategy: 'chain', description: 'd' }] })
  }).toThrow(/不能包含 "#"/)
})

it('validateWorkflowManifest：guidelineRevision 校验', () => {
  const revision = '2023 年修订版（2024-01-20 施行）'
  const declared: WorkflowManifest = {
    id: 'm',
    name: 'n',
    caseType: 'test',
    guidelineRevision: revision,
    stages: [validStage('s1')],
  }
  expect(() => {
    validateWorkflowManifest(declared, { guidelineRevision: revision })
  }).not.toThrow()
  expect(() => {
    validateWorkflowManifest(declared, { guidelineRevision: '2026 年修订版（2026-01-01 施行）' })
  }).toThrow(/不一致/)
  expect(() => {
    validateWorkflowManifest({ ...declared, guidelineRevision: ' ' }, { guidelineRevision: '2026 年修订版（2026-01-01 施行）' })
  }).toThrow(/不能为空字符串/)
  expect(() => {
    validateWorkflowManifest(declared, { guidelineRevision: ' ' })
  }).toThrow(/期望版本不能为空字符串/)
  expect(() => {
    validateWorkflowManifest(
      { id: 'm', name: 'n', caseType: 'test', stages: [validStage('s1')] },
      { guidelineRevision: '2026 年修订版（2026-01-01 施行）' },
    )
  }).toThrow(/未声明/)
})

it('signalMatches：否定语境/句界/零宽匹配与 compileSignal', () => {
  expect(signalMatches('尚未匹配', /匹配/g)).toBe(false) // 否定语境
  expect(signalMatches('已不匹配', /不/g)).toBe(true) // 直接命中
  expect(signalMatches('不', /(?<=不)/g)).toBe(false) // 零宽匹配回退
  const compiled = compileSignal('回退')
  expect(compiled.flags).toBe('gi')
  expect(signalMatches('需要回退', compiled)).toBe(true)
  // A sentence boundary ends the previous clause, so a positive new sentence
  // is not blocked by a negation before the boundary.
  for (const text of ['结论。需要回退', '上一阶段完成。需要立即回退', '前句否定。需要回退', '无需处理；需要回退', '完成\n需要回退']) {
    expect(signalMatches(text, compiled), text).toBe(true)
  }
  expect(signalMatches('不需要回退。需要回退', compiled)).toBe(true)
  expect(signalMatches('需要回退，未发现后续？', compiled)).toBe(false)
  expect(signalMatches('阶段完成。无需回退。', compiled)).toBe(false)
  expect(() => compileSignal('^(a+)+$')).toThrow(/灾难性回溯/)
})

it('validateWorkflowManifest：计划选择标注', () => {
  const manifest = (...stages: WorkflowManifest['stages']): WorkflowManifest =>
    ({ id: 'm', name: 'n', caseType: 'test', stages })

  expect(() => {
    validateWorkflowManifest(manifest(
      validStage('s1'),
      { ...validStage('s2'), selection: { kind: 'analysis', requiresGrounds: ['novelty'] } },
    ))
  }).not.toThrow()
  expect(() => {
    validateWorkflowManifest(manifest(
      validStage('s1'),
      { ...validStage('s2'), selection: { kind: 'dependent', requiresStages: ['s1'] } },
    ))
  }).not.toThrow()
  expect(() => {
    validateWorkflowManifest(manifest(
      { ...validStage('s1'), selection: { kind: 'mandatory' } },
    ))
  }).not.toThrow()
  expect(() => {
    validateWorkflowManifest(manifest(
      { ...validStage('s1'), selection: { kind: 'bogus' as never } },
    ))
  }).toThrow(/unreachable variant/)

  expect(() => {
    validateWorkflowManifest(manifest(
      { ...validStage('s1'), selection: { kind: 'analysis', requiresGrounds: [] } },
    ))
  }).toThrow(/requiresGrounds 不能为空数组/)
  expect(() => {
    validateWorkflowManifest(manifest(
      { ...validStage('s1'), selection: { kind: 'analysis', requiresGrounds: ['novelty', 'novelty'] } },
    ))
  }).toThrow(/含重复项/)
  expect(() => {
    validateWorkflowManifest(manifest(
      { ...validStage('s1'), selection: { kind: 'analysis', requiresGrounds: [' '] } },
    ))
  }).toThrow(/含空字符串/)
  expect(() => {
    validateWorkflowManifest(manifest(
      { ...validStage('s1'), selection: { kind: 'dependent', requiresStages: ['s1'] } },
    ))
  }).toThrow(/不能指向自身/)
  expect(() => {
    validateWorkflowManifest(manifest(
      { ...validStage('s1'), selection: { kind: 'dependent', requiresStages: ['ghost'] } },
    ))
  }).toThrow(/不存在或非前序/)
  expect(() => {
    validateWorkflowManifest(manifest(
      validStage('s1'),
      { ...validStage('s2'), selection: { kind: 'dependent', requiresStages: ['s1'] } },
      { ...validStage('s3'), selection: { kind: 'dependent', requiresStages: ['s2'] } },
    ))
  }).toThrow(/不能依赖另一个 dependent/)
})
