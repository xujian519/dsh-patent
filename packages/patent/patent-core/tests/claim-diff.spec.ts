import { describe, expect, it } from 'vitest'
import { diffClaims, formatClaimDiffReport } from '../src/claim-diff/index.ts'

const BASE = [
  '1. 一种装置，包括壳体。',
  '2. 根据权利要求1所述的装置，其特征在于，还包括弹簧。',
  '3. 根据权利要求1所述的装置，其特征在于，所述壳体为圆柱形。',
].join('\n')

describe('diffClaims', () => {
  it('两轮一致时全部归入 unchanged', () => {
    const report = diffClaims(BASE, BASE)
    expect(report.changed).toBe(false)
    expect(report.diffs.map(entry => entry.kind)).toEqual(['unchanged', 'unchanged', 'unchanged'])
    expect(report).toMatchObject({
      added: 0,
      removed: 0,
      amended: 0,
      renumbered: 0,
      unchanged: 3,
      previousParsed: true,
      nextParsed: true,
      warnings: [],
    })
  })

  it('新增从属权利要求', () => {
    const report = diffClaims(BASE, `${BASE}\n4. 根据权利要求1所述的装置，其特征在于，还包括阀体。`)
    expect(report.changed).toBe(true)
    expect(report.added).toBe(1)
    expect(report.unchanged).toBe(3)
    expect(report.diffs.find(entry => entry.kind === 'added')).toMatchObject({
      claimNo: 4,
      after: '根据权利要求1所述的装置，其特征在于，还包括阀体。',
    })
  })

  it('删除权项时按上一轮编号记录 before', () => {
    const next = [
      '1. 一种装置，包括壳体。',
      '3. 根据权利要求1所述的装置，其特征在于，所述壳体为圆柱形。',
    ].join('\n')
    const report = diffClaims(BASE, next)
    expect(report.removed).toBe(1)
    expect(report.unchanged).toBe(2)
    expect(report.diffs.find(entry => entry.kind === 'removed')).toEqual({
      kind: 'removed',
      claimNo: 2,
      before: '根据权利要求1所述的装置，其特征在于，还包括弹簧。',
    })
  })

  it('同一权项号正文变化归入 amended', () => {
    const next = BASE.replace('还包括弹簧', '还包括螺旋弹簧')
    const report = diffClaims(BASE, next)
    expect(report.amended).toBe(1)
    const amended = report.diffs.find(entry => entry.kind === 'amended')
    expect(amended).toMatchObject({
      claimNo: 2,
      before: '根据权利要求1所述的装置，其特征在于，还包括弹簧。',
      after: '根据权利要求1所述的装置，其特征在于，还包括螺旋弹簧。',
    })
    expect(amended?.basisHint).toBe('unresolved')
  })

  it('修改片段能在上一轮权项中找到时标为 claims 依据候选', () => {
    const previous = [
      '1. 一种装置，包括壳体。',
      '2. 根据权利要求1所述的装置，其特征在于，还包括弹簧。',
      '3. 根据权利要求1所述的装置，其特征在于，还包括阀体。',
    ].join('\n')
    const next = previous.replace(
      '还包括弹簧。',
      '还包括弹簧，还包括阀体。',
    )
    const report = diffClaims(previous, next)
    expect(report.amended).toBe(1)
    expect(report.diffs.find(entry => entry.kind === 'amended')?.basisHint).toBe('claims')
  })

  it('纯编号重排归入 renumbered，不计入删除与新增', () => {
    const previous = [
      '1. 一种装置，包括壳体。',
      '2. 根据权利要求1所述的装置，其特征在于，还包括弹簧。',
    ].join('\n')
    const next = [
      '1. 根据权利要求2所述的装置，其特征在于，还包括弹簧。',
      '2. 一种装置，包括壳体。',
    ].join('\n')
    const report = diffClaims(previous, next)
    expect(report.changed).toBe(true)
    expect(report.removed).toBe(0)
    expect(report.added).toBe(0)
    expect(report.renumbered).toBe(2)
    expect(report.unchanged).toBe(0)
    expect(report.diffs.map(entry => [entry.kind, entry.claimNo, entry.previousNo])).toEqual([
      ['renumbered', 1, 2],
      ['renumbered', 2, 1],
    ])
  })

  it('空输入不报变化', () => {
    const report = diffClaims('', '')
    expect(report).toMatchObject({
      comparable: true,
      changed: false,
      diffs: [],
      added: 0,
      removed: 0,
      amended: 0,
      renumbered: 0,
      unchanged: 0,
      previousParsed: false,
      nextParsed: false,
      warnings: [],
    })
    const text = formatClaimDiffReport(report)
    expect(text).toContain('两侧均为空，没有可比较的权利要求。')
    expect(text).not.toContain('两版权项文本一致')
  })

  it('F-PAT-409：两侧都无法解析时报告不可比较且 changed 不为未修改', () => {
    const report = diffClaims('旧草稿，没有行首编号。', '新草稿，内容完全不同，也没有行首编号。')
    expect(report).toMatchObject({
      comparable: false,
      changed: true,
      diffs: [],
      added: 0,
      removed: 0,
      amended: 0,
      renumbered: 0,
      unchanged: 0,
      previousParsed: false,
      nextParsed: false,
    })
    expect(report.warnings).toHaveLength(2)
    const text = formatClaimDiffReport(report)
    expect(text).toContain('两侧权项文本无法比较（至少一侧未解析出权利要求），不能判定是否修改权利要求。')
    expect(text).not.toContain('文本一致')
    expect(text).not.toContain('本次未修改')
    expect(text).not.toContain('两版权项文本一致')
  })

  it('F-PAT-409：两侧相同但都无法解析时同样不可比较', () => {
    const report = diffClaims('旧草稿，没有行首编号。', '旧草稿，没有行首编号。')
    expect(report.comparable).toBe(false)
    expect(report.changed).toBe(true)
    const text = formatClaimDiffReport(report)
    expect(text).not.toContain('文本一致')
    expect(text).toContain('无法比较')
  })

  it('F-PAT-409：单侧不可解析时不输出一致或未修改结论', () => {
    const report = diffClaims('上一轮没有行首编号', '1. 一种装置，包括壳体。')
    expect(report.comparable).toBe(false)
    expect(report.changed).toBe(true)
    const text = formatClaimDiffReport(report)
    expect(text).toContain('警告：上一轮文本未解析出权利要求')
    expect(text).toContain('两侧权项文本无法比较')
    expect(text).not.toContain('权利要求 1：新增')
  })

  it('上一轮为空、本轮有权项时全部归入 added', () => {
    const report = diffClaims('', '1. 一种装置，包括壳体。')
    expect(report.comparable).toBe(true)
    expect(report.changed).toBe(true)
    expect(report.added).toBe(1)
    expect(report.previousParsed).toBe(false)
    expect(report.nextParsed).toBe(true)
    expect(report.warnings).toEqual([])
  })

  it('非空文本解析不出权项时给出告警', () => {
    const report = diffClaims('上一轮没有行首编号', '1. 一种装置，包括壳体。')
    expect(report.previousParsed).toBe(false)
    expect(report.added).toBe(1)
    expect(report.warnings).toEqual(['上一轮文本未解析出权利要求（每项须以行首编号开头，如「1. …」）'])
  })

  it('本轮非空文本解析不出权项时同样告警', () => {
    const report = diffClaims('1. 一种装置，包括壳体。', '本轮没有行首编号')
    expect(report.nextParsed).toBe(false)
    expect(report.removed).toBe(1)
    expect(report.warnings).toEqual(['本轮文本未解析出权利要求（每项须以行首编号开头，如「1. …」）'])
  })
})

describe('formatClaimDiffReport', () => {
  it('无变化时明示两轮一致', () => {
    const text = formatClaimDiffReport(diffClaims(BASE, BASE))
    expect(text).toContain('新增 0、删除 0、修改 0、编号调整 0、未改 3')
    expect(text).toContain('两版权项文本一致，本次未修改权利要求。')
  })

  it('逐项渲染修改、删除与编号调整，并标注依据候选', () => {
    const previous = [
      '1. 一种装置，包括壳体。',
      '2. 根据权利要求1所述的装置，其特征在于，还包括弹簧。',
      '3. 根据权利要求1所述的装置，其特征在于，还包括阀体。',
    ].join('\n')
    const next = [
      '1. 一种装置，包括壳体。',
      '2. 根据权利要求1所述的装置，其特征在于，还包括弹簧，还包括阀体。',
    ].join('\n')
    const text = formatClaimDiffReport(diffClaims(previous, next))
    expect(text).toContain('权利要求 2：修改')
    expect(text).toContain('依据候选：上一轮权项')
    expect(text).toContain('权利要求 3：删除')
  })

  it('编号调整单独成行', () => {
    const previous = '1. 一种装置，包括壳体。\n2. 一种方法，包括步骤A。'
    const next = '1. 一种方法，包括步骤A。\n2. 一种装置，包括壳体。'
    const text = formatClaimDiffReport(diffClaims(previous, next))
    expect(text).toContain('由第 1 项调整为第 2 项（内容未改）')
    expect(text).toContain('由第 2 项调整为第 1 项（内容未改）')
  })

  it('解析告警随报告渲染', () => {
    const text = formatClaimDiffReport(diffClaims('上一轮没有行首编号', '1. 一种装置，包括壳体。'))
    expect(text).toContain('警告：上一轮文本未解析出权利要求')
  })

  it('新增项单独成行', () => {
    const text = formatClaimDiffReport(diffClaims('1. 一种装置，包括壳体。', '1. 一种装置，包括壳体。\n2. 一种方法，包括步骤A。'))
    expect(text).toContain('权利要求 2：新增')
    expect(text).toContain('一种方法，包括步骤A。')
  })

  it('新增片段的依据候选命中上一轮文本时标注', () => {
    const previous = '1. 一种装置，包括壳体。\n（说明：一种方法，包括步骤A）'
    const next = '1. 一种装置，包括壳体。\n2. 一种方法，包括步骤A。'
    const text = formatClaimDiffReport(diffClaims(previous, next))
    expect(text).toContain('权利要求 2：新增')
    expect(text).toContain('依据候选：上一轮权项')
  })

  it('长正文在渲染时截断并保留完整结构化结果', () => {
    const long = '一种装置，包括壳体，' + '所述壳体为圆柱形，'.repeat(20)
    const report = diffClaims(`1. ${long}`, `1. ${long}，还包括弹簧。`)
    const text = formatClaimDiffReport(report)
    expect(text).toContain('…')
    expect(report.diffs[0]?.after).toContain('还包括弹簧')
  })

  it('调用方构造的编号调整项缺少 previousNo 时以本轮编号显示', () => {
    const text = formatClaimDiffReport({
      comparable: true,
      changed: true,
      diffs: [{ kind: 'renumbered', claimNo: 2, before: '旧', after: '新' }],
      added: 0,
      removed: 0,
      amended: 0,
      renumbered: 1,
      unchanged: 0,
      previousParsed: true,
      nextParsed: true,
      warnings: [],
    })
    expect(text).toContain('由第 2 项调整为第 2 项（内容未改）')
  })

  it('调用方构造的修改项缺少正文时显示无', () => {
    const text = formatClaimDiffReport({
      comparable: true,
      changed: true,
      diffs: [{ kind: 'amended', claimNo: 1, basisHint: 'unresolved' }],
      added: 0,
      removed: 0,
      amended: 1,
      renumbered: 0,
      unchanged: 0,
      previousParsed: true,
      nextParsed: true,
      warnings: [],
    })
    expect(text).toContain('前：（无） → 后：（无）')
  })

  it('删除与编号调整落在同一权项号时按删除在前排序', () => {
    const previous = '1. 一种装置，包括壳体。\n2. 根据权利要求1所述的装置，其特征在于，还包括弹簧。'
    const next = '1. 根据权利要求1所述的装置，其特征在于，还包括弹簧。'
    const report = diffClaims(previous, next)
    expect(report.removed).toBe(1)
    expect(report.renumbered).toBe(1)
    expect(report.diffs.map(entry => entry.kind)).toEqual(['removed', 'renumbered'])
  })
})
