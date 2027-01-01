import { expect, it } from 'vitest'
import { splitClaimSegments } from '@deepseek-ai/dsh-patent-core'
import {
  normalizeWhitespace,
  validateClaimTextStructure,
  validateElements,
} from '../../src/claim-chart/runtime/element-validator.ts'
import type { ClaimElement } from '../../src/claim-chart/protocol/types.ts'

const CLAIM = '1. 一种过滤装置，包括壳体和滤芯，所述滤芯含有活性炭。'

function el(id: string, text: string): ClaimElement {
  return { id, claimNo: Number(id[0]), text, kind: 'limitation' }
}

it('normalizeWhitespace 归一化空白', () => {
  expect(normalizeWhitespace(' 包括壳体  和滤芯\n')).toBe('包括壳体 和滤芯')
})

it('合法要素全部通过', () => {
  const res = validateElements([el('1a', '包括壳体'), el('1b', '和滤芯'), el('1c', '所述滤芯含有活性炭')], CLAIM)
  expect(res.ok).toBe(true)
})

it('要素文本被改写（非原文连续子串）时报错', () => {
  const res = validateElements([el('1a', '包括外壳')], CLAIM)
  expect(res.ok).toBe(false)
  if (!res.ok) {
    expect(res.errors[0]!.includes('不是权利要求原文的连续子串')).toBeTruthy()
  }
})

it('要素编号跳号时报错', () => {
  const res = validateElements([el('1a', '包括壳体'), el('1c', '和滤芯')], CLAIM)
  expect(res.ok).toBe(false)
  if (!res.ok) {
    expect(res.errors.some(e => e.includes('跳号'))).toBeTruthy()
  }
})

it('编号重复与格式非法报错', () => {
  const res = validateElements([el('1a', '包括壳体'), el('1a', '和滤芯'), el('X', '所述滤芯含有活性炭')], CLAIM)
  expect(res.ok).toBe(false)
  if (!res.ok) {
    expect(res.errors.some(e => e.includes('重复'))).toBeTruthy()
    expect(res.errors.some(e => e.includes('格式非法'))).toBeTruthy()
  }
})

it('claimNo 与编号不一致报错', () => {
  const res = validateElements([{ id: '1a', claimNo: 2, text: '包括壳体', kind: 'limitation' }], CLAIM)
  expect(res.ok).toBe(false)
  if (!res.ok) {
    expect(res.errors.some(e => e.includes('claimNo'))).toBeTruthy()
  }
})

it('权利要求原文为空或要素列表为空报错', () => {
  expect(validateElements([el('1a', 'x')], '').ok).toBe(false)
  expect(validateElements([], CLAIM).ok).toBe(false)
})

it('原文编号结构非法且要素列表为空时，两类错误一并报告', () => {
  const res = validateElements([], '1. 一种装置，包括壳体。\n3. 根据权利要求1所述的装置，还包括滤芯。')
  expect(res.ok).toBe(false)
  if (!res.ok) {
    expect(res.errors.some(e => e.includes('跳号'))).toBeTruthy()
    expect(res.errors.some(e => e.includes('要素列表为空'))).toBeTruthy()
  }
})

it('claim 原文含换行折行时要素仍通过（空白不参与比较）', () => {
  const wrapped = '1. 一种过滤装置，包括\n壳体和滤芯，所述滤芯含有活性炭。'
  const res = validateElements([el('1a', '包括壳体'), el('1b', '和滤芯'), el('1c', '所述滤芯含有活性炭')], wrapped)
  expect(res.ok).toBe(true)
})

it('多 claim 共存且各自连续时通过，跨 claim 跳号报错', () => {
  const multi = '1. 一种过滤装置，包括壳体和滤芯。\n2. 所述滤芯含有活性炭。'
  const ok = validateElements([el('1a', '包括壳体'), el('1b', '和滤芯'), el('2a', '所述滤芯含有活性炭')], multi)
  expect(ok.ok).toBe(true)

  const bad = validateElements(
    [el('1a', '包括壳体'), el('1b', '和滤芯'), el('2a', '所述滤芯含有活性炭'), el('2c', '活性炭')],
    multi,
  )
  expect(bad.ok).toBe(false)
  if (!bad.ok) {
    expect(bad.errors.some(e => e.includes('跳号'))).toBeTruthy()
  }
})

it('要素文本必须来自自身 claim 段（跨 claim 借用被拒）', () => {
  const multi = '1. 一种过滤装置，包括壳体和滤芯。\n2. 如权利要求1所述，所述滤芯含有活性炭。'
  // 1a 的文本实际来自 claim 2 的段 → 应在 claim 1 段内找不到
  const bad = validateElements([el('1a', '所述滤芯含有活性炭'), el('2a', '所述滤芯含有活性炭')], multi)
  expect(bad.ok).toBe(false)
  if (!bad.ok) {
    expect(bad.errors.some(e => e.includes('claim 1 段内未找到'))).toBeTruthy()
  }
  // 各自段内命中则通过
  const ok = validateElements([el('1a', '包括壳体'), el('1b', '和滤芯'), el('2a', '所述滤芯含有活性炭')], multi)
  expect(ok.ok).toBe(true)
})

it('空白-only 要素文本报错', () => {
  const res = validateElements([el('1a', '   ')], CLAIM)
  expect(res.ok).toBe(false)
  if (!res.ok) {
    expect(res.errors.some(e => e.includes('文本为空'))).toBeTruthy()
  }
})

it('要素 claimNo 在原文中没有对应段落时报错（不回退全文）', () => {
  const res = validateElements([el('5a', '包括壳体')], CLAIM)
  expect(res.ok).toBe(false)
  if (!res.ok) {
    expect(res.errors.some(e => e.includes('没有对应段落'))).toBeTruthy()
  }
})

it('无行首编号的单条权利要求仍回退全文校验', () => {
  const res = validateElements([el('1a', '包括壳体')], '一种装置，包括壳体和滤芯。')
  expect(res.ok).toBe(true)
})

// —— R-41 回归：权利要求原文编号结构校验 ——

it('R-41: 行首子项编号 1.1 不当作新权项，随所属权项保留', () => {
  // 子项的「1.1」若被当成第 1 项，会覆盖真正的第 1 项，权项正文整段丢失。
  const text = [
    '1. 一种装置，其特征在于：',
    '1.1 包括壳体；',
    '1.2 包括滤芯。',
    '2. 根据权利要求1所述的装置，其特征在于，还包括泵。',
  ].join('\n')
  const segments = splitClaimSegments(text)
  expect([...segments.keys()]).toEqual([1, 2])
  expect(segments.get(1)).toContain('1.1 包括壳体')
  expect(segments.get(1)).toContain('1.2 包括滤芯')
  expect(validateClaimTextStructure(text)).toEqual([])
})

it('R-41: 重复权项号被 validateClaimTextStructure 拒绝（后者覆盖前者的静默丢弃被拦截）', () => {
  // splitClaimSegments 用 Map.set 收集：重复 1. 时后者覆盖前者，第一条被静默丢弃。
  // validateClaimTextStructure 直接扫描原文，能检测到重复。
  const duplicate = '1. 一种装置，包括壳体。\n1. 根据权利要求1所述的装置，还包括滤芯。'
  const segments = splitClaimSegments(duplicate)
  // Map 只有一个 entry（后者覆盖前者）—— 这是 bug 证据
  expect(segments.size).toBe(1)
  // 新校验函数接收原始文本，能检测重复
  const errors = validateClaimTextStructure(duplicate)
  expect(errors.length).toBeGreaterThan(0)
  expect(errors[0]!.includes('重复')).toBeTruthy()
})

it('R-41: 跳号权项号被 validateClaimTextStructure 拒绝', () => {
  const skipped = '1. 一种装置，包括壳体。\n3. 根据权利要求1所述的装置，还包括滤芯。'
  const errors = validateClaimTextStructure(skipped)
  expect(errors.length).toBeGreaterThan(0)
  expect(errors[0]!.includes('跳号')).toBeTruthy()
})

it('R-41: 编号不从 1 开始被拒绝', () => {
  const notFrom1 = '2. 根据权利要求1所述的装置，还包括滤芯。'
  const errors = validateClaimTextStructure(notFrom1)
  expect(errors.length).toBeGreaterThan(0)
  expect(errors[0]!.includes('从 1 开始')).toBeTruthy()
})

it('unsafe line claim numbers are reported and do not become segments', () => {
  const source = '1. 一种装置，包括壳体。\n10000000000000000. 一种装置。\n2. 根据权利要求1所述的装置，还包括滤芯。'
  const errors = validateClaimTextStructure(source)
  expect(errors.some(error => error.includes('安全表示'))).toBe(true)
  expect([...splitClaimSegments(source).keys()]).toEqual([1, 2])
})

it('rejects an element id prefix outside safe integers', () => {
  const res = validateElements(
    [{ id: '9007199254740993a', claimNo: 9007199254740992, text: '包括壳体', kind: 'limitation' }],
    CLAIM,
  )
  expect(res.ok).toBe(false)
  if (!res.ok) {
    expect(res.errors.some(error => error.includes('安全表示'))).toBeTruthy()
  }
})

it('R-41: 正常连续编号全部通过', () => {
  const ok = '1. 一种装置，包括壳体。\n2. 根据权利要求1所述的装置，还包括滤芯。'
  const errors = validateClaimTextStructure(ok)
  expect(errors.length).toBe(0)
})

it('R-41: 无编号单条 claim 放行', () => {
  const single = '一种装置，包括壳体和滤芯。'
  const errors = validateClaimTextStructure(single)
  expect(errors.length).toBe(0)
})

it('R-41: validateElements 在要素校验前先跑结构校验', () => {
  // 跳号 1,3 → validateElements 先报结构错误
  const skipped = '1. 一种装置，包括壳体。\n3. 根据权利要求1所述的装置，还包括滤芯。'
  const res = validateElements([el('1a', '包括壳体')], skipped)
  expect(res.ok).toBe(false)
  if (!res.ok) {
    expect(res.errors.some(e => e.includes('跳号'))).toBeTruthy()
  }
})

it('R-41: validateElements 也能捕获重复编号', () => {
  const duplicate = '1. 一种装置，包括壳体。\n1. 根据权利要求1所述的装置，还包括滤芯。'
  const res = validateElements([el('1a', '包括壳体')], duplicate)
  expect(res.ok).toBe(false)
  if (!res.ok) {
    expect(res.errors.some(e => e.includes('重复'))).toBeTruthy()
  }
})

it('F-PAT-499：多权项只拆部分权项时报错点名缺项', () => {
  const multi = '1. 一种过滤装置，包括壳体和滤芯。\n2. 根据权利要求1所述的装置，还包括活性炭。'
  const onlyIndependent = validateElements([el('1a', '包括壳体')], multi)
  expect(onlyIndependent.ok).toBe(false)
  if (!onlyIndependent.ok) {
    expect(onlyIndependent.errors.some(error => error.includes('权利要求 2 缺少要素'))).toBe(true)
  }
  const onlyDependent = validateElements([el('2a', '还包括活性炭')], multi)
  expect(onlyDependent.ok).toBe(false)
  if (!onlyDependent.ok) {
    expect(onlyDependent.errors.some(error => error.includes('权利要求 1 缺少要素'))).toBe(true)
  }
})

it('F-PAT-499：遗漏中间从权项时报错且仍保留编号结构错误', () => {
  const multi = [
    '1. 一种过滤装置，包括壳体。',
    '2. 根据权利要求1所述的装置，还包括滤芯。',
    '3. 根据权利要求2所述的装置，还包括活性炭。',
  ].join('\n')
  const missingMiddle = validateElements([el('1a', '包括壳体'), el('3a', '还包括活性炭')], multi)
  expect(missingMiddle.ok).toBe(false)
  if (!missingMiddle.ok) {
    expect(missingMiddle.errors).toContain('权利要求 2 缺少要素（原文含该权项但未拆分其要素）')
  }
  const duplicateAndGap = '1. 一种过滤装置，包括壳体。\n1. 重复第一项。\n3. 根据权利要求1所述的装置。'
  const bad = validateElements([el('1a', '包括壳体')], duplicateAndGap)
  expect(bad.ok).toBe(false)
  if (!bad.ok) {
    expect(bad.errors.some(error => error.includes('重复'))).toBe(true)
    expect(bad.errors.some(error => error.includes('跳号'))).toBe(true)
    expect(bad.errors.some(error => error.includes('权利要求 3 缺少要素'))).toBe(true)
  }
})

it('R-41: 第 27 个要素使用 aa 后缀时通过连续性校验（双射 26 进制）', () => {
  const suffixes = Array.from({ length: 27 }, (_, i) => {
    let n = i + 1
    let suffix = ''
    while (n > 0) {
      const remainder = (n - 1) % 26
      suffix = String.fromCharCode('a'.charCodeAt(0) + remainder) + suffix
      n = Math.floor((n - 1) / 26)
    }
    return suffix
  })
  const features = suffixes.map((_, i) => `特征${i + 1}`)
  const claim = `1. 一种装置，${features.join('、')}。`
  const elements: ClaimElement[] = features.map((text, i) => ({
    id: `1${suffixes[i]}`,
    claimNo: 1,
    text,
    kind: 'limitation',
  }))
  expect(suffixes[25]).toBe('z')
  expect(suffixes[26]).toBe('aa')
  expect(validateElements(elements, claim).ok).toBe(true)
})
