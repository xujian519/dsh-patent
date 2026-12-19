import { describe, expect, it } from 'vitest'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CaseId, ComponentId } from '@deepseek-ai/dsh-patent-core'
import { FigurePlanError, createFigurePlan, figurePlanDigest, readFigurePlan, readFigurePlanDraft } from '../src/figure/plan.ts'
import type { FigurePlanDraft } from '../src/figure/plan.ts'

/** 附图规划：结构校验、规范图型、排除理由与摘要稳定性。 */

const RECEIPT = `figure_review@${'a'.repeat(64)}`

/** 一份最小可用的规划草稿。 */
function draft(): FigurePlanDraft {
  return {
    version: 1,
    caseId: brandString<CaseId>('case-1'),
    applicationType: 'invention',
    items: [{
      figureNumber: 1,
      typeId: 'mechanical.section',
      purpose: '表示壳体与端盖的装配关系',
      components: [brandString<ComponentId>('housing')],
      views: [{ kind: 'section', name: 'A-A' }],
      rationale: '权利要求 1 的密封结构需要剖面表达',
    }],
    excluded: [{ typeId: 'appearance.view', reason: '本案请求保护结构，不保护外观' }],
  }
}

/** 取草稿中的第一幅图，测试夹具保证存在。 */
function firstItem(): FigurePlanDraft['items'][number] {
  const item = draft().items[0]
  if (item === undefined) throw new Error('fixture has no figure item')
  return item
}

/** 断言非法输入抛出指定分类的规划错误。 */
function expectPlanError(value: unknown, code: FigurePlanError['code'], fragment: string): void {
  expectPlanFailure(readFigurePlanDraft, value, code, fragment)
}

/** 断言已签发规划读取失败，并核对错误分类与消息。 */
function expectStoredPlanError(value: unknown, code: FigurePlanError['code'], fragment: string): void {
  expectPlanFailure(readFigurePlan, value, code, fragment)
}

/** 以给定读取器执行一次失败断言。 */
function expectPlanFailure(
  read: (value: unknown) => unknown,
  value: unknown,
  code: FigurePlanError['code'],
  fragment: string,
): void {
  try {
    read(value)
  } catch (error) {
    expect(error).toBeInstanceOf(FigurePlanError)
    const planError = error as FigurePlanError
    expect(planError.code).toBe(code)
    expect(planError.message).toContain(fragment)
    return
  }
  throw new Error('expected FigurePlanError')
}

describe('figure plan', () => {
  it('stamps a stable planDigest over the canonical draft', () => {
    const first = createFigurePlan(draft())
    const second = createFigurePlan(draft())
    expect(first.planDigest).toMatch(/^[0-9a-f]{64}$/u)
    expect(second.planDigest).toBe(first.planDigest)
    expect(figurePlanDigest(first)).toBe(first.planDigest)
  })

  it('keeps key order out of the digest', () => {
    const base = createFigurePlan(draft())
    const reordered = {
      excluded: base.excluded,
      items: base.items,
      applicationType: base.applicationType,
      caseId: base.caseId,
      version: base.version,
    } as const satisfies FigurePlanDraft
    expect(figurePlanDigest(reordered)).toBe(base.planDigest)
  })

  it('excludes planDigest and approvalReceiptRef so the receipt can be attached', () => {
    const plan = createFigurePlan(draft())
    const attached = { ...plan, approvalReceiptRef: RECEIPT }
    expect(figurePlanDigest(attached)).toBe(plan.planDigest)
    expect(readFigurePlan(attached).approvalReceiptRef).toBe(RECEIPT)
  })

  it('rejects a draft that already carries a digest or receipt', () => {
    const plan = createFigurePlan(draft())
    expectPlanError({ ...draft(), planDigest: plan.planDigest }, 'shape-invalid', '不能自带 planDigest')
    expectPlanError({ ...draft(), approvalReceiptRef: RECEIPT }, 'shape-invalid', '不能自带 approvalReceiptRef')
  })

  it('rejects an empty item list and a missing excluded list', () => {
    expectPlanError({ ...draft(), items: [] }, 'empty-plan', '至少要有一幅图')
    expectPlanError({ ...draft(), items: 'figure-1' }, 'shape-invalid', 'items 必须是数组')
    const { excluded: _excluded, ...withoutExcluded } = draft()
    expectPlanError(withoutExcluded, 'invalid-exclusion', '必须显式给出数组')
  })

  it('rejects empty purposes and rationales', () => {
    const item = firstItem()
    expectPlanError(
      { ...draft(), items: [{ ...item, purpose: '   ' }] },
      'invalid-item',
      'purpose 必须是非空文本',
    )
    expectPlanError(
      { ...draft(), items: [{ ...item, rationale: '' }] },
      'invalid-item',
      'rationale 必须是非空文本',
    )
  })

  it('rejects duplicate, non-positive and fractional figure numbers', () => {
    const item = firstItem()
    expectPlanError(
      { ...draft(), items: [item, { ...item }] },
      'invalid-item',
      '图号 1 重复',
    )
    expectPlanError(
      { ...draft(), items: [{ ...item, figureNumber: 0 }] },
      'invalid-item',
      '大于 0 的整数',
    )
    expectPlanError(
      { ...draft(), items: [{ ...item, figureNumber: 1.5 }] },
      'invalid-item',
      '大于 0 的整数',
    )
  })

  it('accepts canonical type ids and rejects aliases and escape hatches', () => {
    const item = firstItem()
    expect(readFigurePlanDraft(draft()).items[0]?.typeId).toBe('mechanical.section')
    expectPlanError(
      { ...draft(), items: [{ ...item, typeId: 'cross_section' }] },
      'invalid-item',
      '必须写规范 id mechanical.section',
    )
    expectPlanError(
      { ...draft(), items: [{ ...item, typeId: 'raw_dot' }] },
      'invalid-item',
      '不可用于新案规划',
    )
    expectPlanError(
      { ...draft(), items: [{ ...item, typeId: 'unknown.type' }] },
      'invalid-item',
      '图型没有登记',
    )
    expectPlanError(
      { ...draft(), items: [{ ...item, typeId: '' }] },
      'invalid-item',
      'typeId 必须是非空图型 id',
    )
  })

  it('requires at least one valid view and non-empty view names', () => {
    const item = firstItem()
    expectPlanError(
      { ...draft(), items: [{ ...item, views: [] }] },
      'invalid-item',
      '至少要有一个视图',
    )
    expectPlanError(
      { ...draft(), items: [{ ...item, views: 'A-A' }] },
      'invalid-item',
      'views 必须是数组',
    )
    expectPlanError(
      { ...draft(), items: [{ ...item, views: [{ kind: 'exploded' }] }] },
      'invalid-item',
      'primary/section/detail/auxiliary/state',
    )
    expectPlanError(
      { ...draft(), items: [{ ...item, views: [{ kind: 'primary', name: ' ' }] }] },
      'invalid-item',
      'views[0].name 必须是非空文本',
    )
    expectPlanError(
      { ...draft(), items: [{ ...item, views: [{ kind: 3 }] }] },
      'invalid-item',
      'primary/section/detail/auxiliary/state',
    )
  })

  it('omits an absent view name instead of storing undefined', () => {
    const item = firstItem()
    const plan = readFigurePlanDraft({
      ...draft(),
      items: [{ ...item, views: [{ kind: 'primary' }] }],
    })
    expect(plan.items[0]?.views[0]).toEqual({ kind: 'primary' })
    expect('name' in (plan.items[0]?.views[0] ?? {})).toBe(false)
  })

  it('rejects duplicate or empty component references', () => {
    const item = firstItem()
    expectPlanError(
      { ...draft(), items: [{ ...item, components: ['housing', 'housing'] }] },
      'invalid-item',
      '重复引用组件 housing',
    )
    expectPlanError(
      { ...draft(), items: [{ ...item, components: [''] }] },
      'invalid-item',
      '必须是非空组件 id',
    )
    expectPlanError(
      { ...draft(), items: [{ ...item, components: 'housing' }] },
      'invalid-item',
      'components 必须是数组',
    )
  })

  it('requires readable exclusion reasons and canonical exclusion types', () => {
    expectPlanError(
      { ...draft(), excluded: [{ typeId: 'appearance.view', reason: '  ' }] },
      'invalid-exclusion',
      'reason 必须是非空文本',
    )
    expectPlanError(
      { ...draft(), excluded: [{ typeId: 'appearance_view', reason: '不保护外观' }] },
      'invalid-exclusion',
      '必须写规范 id appearance.view',
    )
    expectPlanError(
      { ...draft(), excluded: [{ typeId: 'template.generic', reason: '模板不适用' }] },
      'invalid-exclusion',
      '不可用于新案规划',
    )
  })

  it('rejects duplicate exclusions and a type that is both planned and excluded', () => {
    expectPlanError(
      {
        ...draft(),
        excluded: [
          { typeId: 'appearance.view', reason: '不保护外观' },
          { typeId: 'appearance.view', reason: '重复' },
        ],
      },
      'invalid-exclusion',
      '重复排除图型 appearance.view',
    )
    expectPlanError(
      {
        ...draft(),
        excluded: [{ typeId: 'mechanical.section', reason: '已规划' }],
      },
      'invalid-exclusion',
      '同一图型不能既规划又排除',
    )
  })

  it('rejects unknown fields, bad versions and bad application types', () => {
    expectPlanError({ ...draft(), extra: true }, 'shape-invalid', '不接受字段 extra')
    expectPlanError({ ...draft(), version: 2 }, 'shape-invalid', 'version 只接受 1')
    expectPlanError({ ...draft(), applicationType: 'design' }, 'shape-invalid', 'invention 或 utility_model')
    expectPlanError({ ...draft(), caseId: '' }, 'shape-invalid', 'caseId 必须是非空字符串')
    expectPlanError([], 'shape-invalid', '必须是 JSON 对象')
  })

  it('reads a stored plan only when its digest still matches', () => {
    const plan = createFigurePlan(draft())
    expect(readFigurePlan(plan).planDigest).toBe(plan.planDigest)
    expectStoredPlanError({ ...plan, planDigest: 'f'.repeat(64) }, 'digest-mismatch', '与内容')
    expectStoredPlanError(
      { ...plan, planDigest: 'abc' },
      'shape-invalid',
      '完整 64 位小写十六进制摘要',
    )
    expectStoredPlanError({ ...plan, approvalReceiptRef: 'review@1' }, 'shape-invalid', 'approvalReceiptRef')
    expectStoredPlanError({ ...plan, approvalReceiptRef: 42 }, 'shape-invalid', 'approvalReceiptRef')
    expectStoredPlanError({ ...plan, extra: true }, 'shape-invalid', '不接受字段 extra')
  })

  it('rejects unregistered content and source kinds', () => {
    const item = firstItem()
    expectPlanError(
      { ...draft(), items: [{ ...item, content: 'not-a-kind' }] },
      'invalid-item',
      'content 不是已登记的内容类别',
    )
    expectPlanError(
      { ...draft(), items: [{ ...item, source: 'not-a-kind' }] },
      'invalid-item',
      'source 不是已登记的来源类别',
    )
  })

  it('changes the digest when any audited content changes', () => {
    const base = createFigurePlan(draft())
    const item = firstItem()
    const variants: FigurePlanDraft[] = [
      { ...draft(), items: [{ ...item, purpose: '另一句目的' }] },
      { ...draft(), items: [{ ...item, rationale: '另一条依据' }] },
      { ...draft(), items: [{ ...item, views: [{ kind: 'detail', name: 'B' }] }] },
      { ...draft(), excluded: [{ typeId: 'appearance.view', reason: '另一条理由' }] },
      { ...draft(), applicationType: 'utility_model' },
    ]
    for (const variant of variants) {
      expect(createFigurePlan(variant).planDigest).not.toBe(base.planDigest)
    }
  })
})
