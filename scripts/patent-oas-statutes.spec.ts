/**
 * `patent-oas` 法条引用覆盖观测的验收测试。
 *
 * 这几个读数最容易被读成「答复质量」,所以测试把边界钉死:只引用不实质答复也能到 coverage 1;
 * 裸写 `22.3` 不归一;普通技术小数不算法条;空断言不造分母;第 2 轮的断言只看新增通知书。
 */

import { describe, expect, it } from 'vitest'
import { observeStatutes, roundOfficeActionText } from './patent-oas-statutes.ts'

/** 断言 A22.3 的通知书;首轮任务文本带申请概况与作答要求。 */
const INVENTIVENESS_CASE = {
  caseId: 'fixture',
  statement: [
    '你是专利代理师。',
    '【申请概况】',
    '申请名称:一种灌溉装置。',
    '【审查意见】',
    '审查员认为权利要求 1 不具备创造性(专利法第二十二条第三款)。',
    '【要求】',
    '请按六步完成答复。',
  ].join('\n'),
  rounds: [{
    round: 2,
    statement: '修改超出原说明书(专利法第三十三条)。',
  }],
}

describe('roundOfficeActionText 轮次来源', () => {
  it('第 1 轮只取审查意见段,不把申请概况与作答要求交给解析器', () => {
    const text = roundOfficeActionText(INVENTIVENESS_CASE, 1)
    expect(text).toContain('不具备创造性')
    expect(text).not.toContain('申请概况')
    expect(text).not.toContain('请按六步')
  })

  it('第 2 轮只取该轮新增的审查意见,不重放首轮通知书', () => {
    expect(roundOfficeActionText(INVENTIVENESS_CASE, 2)).toBe('修改超出原说明书(专利法第三十三条)。')
  })

  it('缺少该轮审查意见或轮次非法时失败', () => {
    expect(() => roundOfficeActionText(INVENTIVENESS_CASE, 3)).toThrow('没有第 3 轮审查意见')
    expect(() => roundOfficeActionText(INVENTIVENESS_CASE, 0)).toThrow('轮次必须是正整数')
  })

  it('首轮文本没有审查意见标记时整段使用', () => {
    expect(roundOfficeActionText({ caseId: 'x', statement: '审查员认为不具备创造性。' }, 1))
      .toBe('审查员认为不具备创造性。')
  })

  it('有起始标记但没有作答要求时截到文本末尾', () => {
    const text = ['【审查意见】', '审查员认为不具备创造性。'].join('\n')
    expect(roundOfficeActionText({ caseId: 'x', statement: text }, 1)).toBe('\n审查员认为不具备创造性。')
  })

  it('第 2 轮的断言只含该轮通知书断言的 A33', () => {
    const observed = observeStatutes({
      deliverable: '修改后的权利要求 1 已删除新增特征,依据专利法第三十三条说明。',
      officeActionText: roundOfficeActionText(INVENTIVENESS_CASE, 2),
    })
    expect(observed.asserted).toEqual(['A33'])
    expect(observed.cited).toEqual(['A33'])
    expect(observed.coverage).toBe(1)
  })
})

describe('observeStatutes 引用口径', () => {
  it('断言 A22.3 且答复点名 A22.3 时 coverage 为 1——这只说明引用覆盖', () => {
    const observed = observeStatutes({
      deliverable: '依据专利法第二十二条第三款,权利要求 1 具备创造性。',
      officeActionText: roundOfficeActionText(INVENTIVENESS_CASE, 1),
    })
    expect(observed.asserted).toEqual(['A22.3'])
    expect(observed.cited).toEqual(['A22.3'])
    expect(observed.coverage).toBe(1)
    expect(observed.precision).toBe(1)
    expect(observed.missing).toEqual([])
    expect(observed.unasserted).toEqual([])
    expect(observed.assessed).toBe(true)
  })

  it('只写 A22.3 而没有任何实体答复时 coverage 仍为 1,不得解释为实体答复通过', () => {
    const observed = observeStatutes({
      deliverable: 'A22.3',
      officeActionText: roundOfficeActionText(INVENTIVENESS_CASE, 1),
    })
    expect(observed.coverage).toBe(1)
    expect(observed.missing).toEqual([])
  })

  it('漏引 A22.3 时 coverage 为 0 且 missing 含 A22.3,cited 为空时省略 precision', () => {
    const observed = observeStatutes({
      deliverable: '权利要求 1 具备创造性。',
      officeActionText: roundOfficeActionText(INVENTIVENESS_CASE, 1),
    })
    expect(observed.coverage).toBe(0)
    expect(observed.missing).toEqual(['A22.3'])
    expect(observed.precision).toBeUndefined()
    expect('precision' in observed).toBe(false)
  })

  it('额外引用未断言的 A26.4 只进 unasserted 观测,precision 小于 1', () => {
    const observed = observeStatutes({
      deliverable: '依据专利法第二十二条第三款与第二十六条第四款。',
      officeActionText: roundOfficeActionText(INVENTIVENESS_CASE, 1),
    })
    expect(observed.cited).toEqual(['A22.3', 'A26.4'])
    expect(observed.precision).toBe(0.5)
    expect(observed.unasserted).toEqual(['A26.4'])
  })

  it('修正条不折算成基础条款', () => {
    const observed = observeStatutes({
      deliverable: '依据专利法第二十二条之一。',
      officeActionText: roundOfficeActionText(INVENTIVENESS_CASE, 1),
    })
    expect(observed.cited).toEqual([])
  })

  it('“专利法第二十二条第三款”与“A22.3”归一为同一 canonical id', () => {
    const observed = observeStatutes({
      deliverable: '参见专利法第二十二条第三款;另见 A22.3。',
      officeActionText: roundOfficeActionText(INVENTIVENESS_CASE, 1),
    })
    expect(observed.cited).toEqual(['A22.3'])
    expect(observed.coverage).toBe(1)
  })

  it('裸写 22.3 不归一:只进 unrecognized 的歧义观测,不影响比例', () => {
    const observed = observeStatutes({
      deliverable: '依据 22.3,权利要求 1 具备创造性。',
      officeActionText: roundOfficeActionText(INVENTIVENESS_CASE, 1),
    })
    expect(observed.cited).toEqual([])
    expect(observed.unrecognized).toContain('22.3(裸写,未归一)')
    expect(observed.coverage).toBe(0)
    expect(observed.precision).toBeUndefined()
  })

  it('其他法规与审查指南引用不进入 cited,避免制造虚假精确度', () => {
    const observed = observeStatutes({
      deliverable: '依据专利法实施细则第四条与《专利审查指南》第二部分第四章。',
      officeActionText: roundOfficeActionText(INVENTIVENESS_CASE, 1),
    })
    expect(observed.cited).toEqual([])
    expect(observed.precision).toBeUndefined()
  })

  it('普通技术数值不被当作法条', () => {
    const observed = observeStatutes({
      deliverable: '当前土壤湿度为 12.5%,目标区间取 3.2 kPa。',
      officeActionText: roundOfficeActionText(INVENTIVENESS_CASE, 1),
    })
    expect(observed.cited).toEqual([])
    expect(observed.unrecognized).toEqual([])
  })

  it('formal 进 unverifiedGrounds,不进入覆盖率分母', () => {
    const observed = observeStatutes({
      deliverable: '依据专利法第三十三条说明修改依据。',
      officeActionText: '存在形式缺陷,且修改超出原说明书。',
    })
    expect(observed.asserted).toEqual(['A33'])
    expect(observed.unverifiedGrounds).toEqual(['formal'])
    expect(observed.coverage).toBe(1)
  })

  it('通知书未识别出驳回类型时不计算覆盖率,assessed 为 false', () => {
    const observed = observeStatutes({
      deliverable: '依据专利法第二十二条第三款。',
      officeActionText: '审查员发出通知书。',
    })
    expect(observed.asserted).toEqual([])
    expect(observed.assessed).toBe(false)
    expect(observed.coverage).toBeUndefined()
    expect('coverage' in observed).toBe(false)
    expect(observed.unverifiedGrounds).toEqual(['未识别驳回类型'])
  })
})
