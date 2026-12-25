import { describe, expect, it } from 'vitest'
import {
  deriveClaimUnits,
  deriveCoverageEntries,
  hasClaimNumbering,
  hasEmbodimentSection,
  splitClaims,
} from '../src/tool/claim-inputs.ts'

const CLAIMS = [
  '1. 一种检测装置，其特征在于，包括所述壳体与所述弹簧。',
  '2. 根据权利要求1所述的检测装置，其特征在于，所述弹簧为螺旋弹簧。',
  '3. 一种通信方法，其特征在于，包括发送所述数据包。',
].join('\n')

const SPECIFICATION = [
  '## 具体实施方式',
  '',
  '本实施例的壳体与弹簧协同工作，数据包由处理器发送。',
].join('\n')

describe('splitClaims', () => {
  it('按递增编号切分，并保留多行正文', () => {
    const segments = splitClaims([
      '1. 一种检测装置，其特征在于，包括所述壳体。',
      '2. 根据权利要求1所述的检测装置，其特征在于，',
      '所述弹簧为螺旋弹簧。',
    ].join('\n'))
    expect(segments.map(segment => segment.number)).toEqual([1, 2])
    expect(segments[0]?.text).toBe('一种检测装置，其特征在于，包括所述壳体。')
    expect(segments[1]?.text).toContain('所述弹簧为螺旋弹簧。')
    expect(hasClaimNumbering(CLAIMS)).toBe(true)
  })

  it('小数与右括号子项都留在当前权项', () => {
    const segments = splitClaims([
      '1. 一种装置，其特征在于，包括壳体，',
      '1.5 倍速下运行。',
      '2）壳体；',
      '2. 根据权利要求1所述的装置，其特征在于，所述壳体为金属。',
    ].join('\n'))
    expect(segments.map(segment => segment.number)).toEqual([1, 2])
    expect(segments[0]?.text).toContain('1.5 倍速下运行。')
    expect(segments[0]?.text).toContain('2）壳体；')
  })

  it('相邻超大权项编号不会被舍入后合并成同一编号', () => {
    const text = [
      '9007199254740992. 一种装置。',
      '9007199254740993. 一种方法。',
    ].join('\n')
    const segments = splitClaims(text)
    expect(segments).toHaveLength(1)
    expect(segments[0]?.number).toBe(1)
    expect(segments[0]?.text).toContain('9007199254740993')
    expect(hasClaimNumbering(text)).toBe(false)
  })

  it('编号后不是权项开头时留在当前权项', () => {
    const segments = splitClaims([
      '1. 一种装置，其特征在于，包括：',
      '2. 壳体；',
      '3. 弹簧。',
      '4. 一种方法，其特征在于，执行。',
    ].join('\n'))
    expect(segments.map(segment => segment.number)).toEqual([1, 4])
    expect(segments[0]?.text).toContain('2. 壳体；')
    expect(segments[0]?.text).toContain('3. 弹簧。')
  })

  it('允许编号断档，后续编号仍开新段', () => {
    const segments = splitClaims([
      '1. 一种装置，其特征在于，包括壳体。',
      '3. 一种方法，其特征在于，包括步骤。',
    ].join('\n'))
    expect(segments.map(segment => segment.number)).toEqual([1, 3])
  })

  it('没有编号时整段视为权项 1，并报告未识别编号', () => {
    const unnumbered = [
      '一种装置，其特征在于，包括壳体。',
      '根据权利要求1所述的装置，其特征在于，所述壳体为金属。',
    ].join('\n')
    expect(splitClaims(unnumbered)).toEqual([{ number: 1, text: unnumbered }])
    expect(hasClaimNumbering(unnumbered)).toBe(false)
    expect(hasClaimNumbering('')).toBe(false)
    expect(splitClaims('')).toEqual([])
  })

  it('中文数字编号按无编号处理', () => {
    const claims = [
      '一、一种装置，其特征在于，包括壳体。',
      '二、根据权利要求1所述的装置，其特征在于，所述壳体为金属。',
    ].join('\n')
    expect(splitClaims(claims)).toEqual([{ number: 1, text: claims }])
    expect(hasClaimNumbering(claims)).toBe(false)
  })
})

describe('deriveClaimUnits', () => {
  it('识别独立/从属、前序部分与特征部分', () => {
    const units = deriveClaimUnits(CLAIMS)
    expect(units.map(unit => unit.number)).toEqual([1, 2, 3])
    expect(units.map(unit => unit.kind)).toEqual(['independent', 'dependent', 'independent'])
    expect(units[0]?.preamble).toBe('一种检测装置')
    expect(units[0]?.characterized).toBe('包括所述壳体与所述弹簧。')
    expect(units[1]?.preamble).toBe('根据权利要求1所述的检测装置')
  })

  it('从属引用的第二分支同样要求行首', () => {
    const units = deriveClaimUnits([
      '1. 一种装置，其特征在于，包括壳体。',
      '2. 权利要求1所述的装置，其特征在于，所述壳体为金属。',
    ].join('\n'))
    expect(units[1]?.kind).toBe('dependent')
  })

  it('没有特征部分时省略 characterized，前序部分取整段开头', () => {
    const [unit] = deriveClaimUnits('1. 一种装置，包括壳体。')
    expect(unit?.preamble).toBe('一种装置，包括壳体')
    expect(unit?.characterized).toBeUndefined()
    const [empty] = deriveClaimUnits('1. 一种装置，其特征在于，')
    expect(empty?.characterized).toBeUndefined()
    const [prefixed] = deriveClaimUnits('其特征在于，包括壳体。')
    expect(prefixed?.preamble).toBe('其特征在于，包括壳体')
  })
})

describe('deriveCoverageEntries', () => {
  it('以具体实施方式整段作为出处', () => {
    const entries = deriveCoverageEntries(CLAIMS, SPECIFICATION)
    expect(entries.map(entry => entry.claim_id)).toEqual(['claim_1', 'claim_2', 'claim_3'])
    expect(entries[0]?.features).toContain('壳体')
    expect(entries[0]?.embodiment_refs).toEqual(['本实施例的壳体与弹簧协同工作，数据包由处理器发送。'])
  })

  it('跳过抽不到特征的权项', () => {
    const claims = [
      '1. 一种装置，其特征在于，包括所述壳体。',
      '2. 一种方法，其特征在于，执行。',
    ].join('\n')
    expect(deriveCoverageEntries(claims, SPECIFICATION).map(entry => entry.claim_id)).toEqual(['claim_1'])
  })

  it('没有具体实施方式章节时不生成覆盖条目', () => {
    const text = ['## 技术领域', '', '本实施例的壳体与弹簧协同工作。'].join('\n')
    expect(hasEmbodimentSection(text)).toBe(false)
    expect(deriveCoverageEntries(CLAIMS, text)).toEqual([])
    expect(deriveCoverageEntries(CLAIMS, '## 具体实施方式\n')).toEqual([])
    expect(hasEmbodimentSection(SPECIFICATION)).toBe(true)
  })
})
