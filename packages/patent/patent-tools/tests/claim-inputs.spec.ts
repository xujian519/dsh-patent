import { describe, expect, it } from 'vitest'
import { deriveClaimRefs, parseClaimDocument } from '@deepseek-ai/dsh-patent-core'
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
  it('按递增编号切分，折行按共享解析器拼接', () => {
    const segments = splitClaims([
      '1. 一种检测装置，其特征在于，包括所述壳体。',
      '2. 根据权利要求1所述的检测装置，其特征在于，',
      '所述弹簧为螺旋弹簧。',
    ].join('\n'))
    expect(segments.map(segment => segment.number)).toEqual([1, 2])
    expect(segments[0]?.text).toBe('一种检测装置，其特征在于，包括所述壳体。')
    expect(segments[1]?.text).toBe('根据权利要求1所述的检测装置，其特征在于，所述弹簧为螺旋弹簧。')
    expect(hasClaimNumbering(CLAIMS)).toBe(true)
  })

  it('兼容 权利要求N： 与冒号编号标题', () => {
    const claims = [
      '权利要求1：一种装置，其特征在于，包括壳体。',
      '权利要求2：根据权利要求1所述的装置，其特征在于，包括滤芯。',
    ].join('\n')
    expect(splitClaims(claims)).toEqual([
      { number: 1, text: '一种装置，其特征在于，包括壳体。' },
      { number: 2, text: '根据权利要求1所述的装置，其特征在于，包括滤芯。' },
    ])
    expect(hasClaimNumbering(claims)).toBe(true)
    expect(deriveClaimUnits(claims).map(unit => unit.kind)).toEqual(['independent', 'dependent'])
    expect(deriveClaimUnits(claims)[1]?.preamble).toBe('根据权利要求1所述的装置')
    const colon = ['1：一种装置。', '2：根据权利要求1所述的装置。'].join('\n')
    expect(splitClaims(colon).map(segment => segment.number)).toEqual([1, 2])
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

  it('按共享解析器切分顶层编号，不再要求编号后出现权项引导语', () => {
    const segments = splitClaims([
      '1. 一种装置，其特征在于，包括：',
      '2. 壳体；',
      '3. 弹簧。',
      '4. 一种方法，其特征在于，执行。',
    ].join('\n'))
    expect(segments.map(segment => segment.number)).toEqual([1, 2, 3, 4])
    expect(segments[0]?.text).toBe('一种装置，其特征在于，包括：')
    expect(segments[1]?.text).toBe('壳体；')
    expect(segments[2]?.text).toBe('弹簧。')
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

describe('F-PAT-476：概括引用从属项与共享解析器一致', () => {
  const CLAIMS_OMNIBUS = [
    '1. 一种检测装置，其特征在于，包括壳体，',
    '所述壳体为金属。',
    '2. 根据前述权利要求中任一项所述的检测装置，其特征在于，还包括滤芯。',
    '3. 根据权利要求1所述的检测装置，其特征是，所述壳体为方形。',
    '4. 根据权利要求1至3中任意一项所述的检测装置，其特征在于，还包括风扇。',
    '5. 根据上述权利要求之一所述的检测装置，其特征在于，还包括盖板。',
  ].join('\n')

  it('概括引用独立成段，与 parseClaimDocument / deriveClaimRefs 逐项一致', () => {
    const segments = splitClaims(CLAIMS_OMNIBUS)
    expect(segments.map(segment => segment.number)).toEqual([1, 2, 3, 4, 5])
    expect(segments[0]?.text).toBe('一种检测装置，其特征在于，包括壳体，所述壳体为金属。')
    expect(segments[1]?.text).toContain('根据前述权利要求中任一项所述')
    expect(segments[1]?.text).toContain('还包括滤芯')
    expect(segments[0]?.text).not.toContain('滤芯')
    const parsed = parseClaimDocument(CLAIMS_OMNIBUS).claims
    expect(segments).toEqual(parsed.map(claim => ({ number: claim.number, text: claim.text })))
    expect(deriveClaimRefs(CLAIMS_OMNIBUS)).toEqual(parsed.map(claim => ({
      claimNo: claim.number,
      claimType: claim.independent ? 'independent' : 'dependent',
      refersTo: claim.references,
    })))
    expect(deriveClaimRefs(CLAIMS_OMNIBUS).map(ref => ref.refersTo)).toEqual([[], [1], [1], [1, 2, 3], [1, 2, 3, 4]])
  })

  it('前序/特征部分识别 其特征在于 与 其特征是', () => {
    const units = deriveClaimUnits(CLAIMS_OMNIBUS)
    expect(units.map(unit => unit.number)).toEqual([1, 2, 3, 4, 5])
    expect(units.map(unit => unit.kind)).toEqual([
      'independent', 'dependent', 'dependent', 'dependent', 'dependent',
    ])
    expect(units[1]?.preamble).toBe('根据前述权利要求中任一项所述的检测装置')
    expect(units[2]?.preamble).toBe('根据权利要求1所述的检测装置')
    expect(units[2]?.characterized).toBe('所述壳体为方形。')
    const [fallback] = deriveClaimUnits('一种检测装置，其特征在于，包括壳体。')
    expect(fallback?.kind).toBe('independent')
  })

  it('覆盖条目按权项分开抽特征，概括引用不把特征并入前项', () => {
    const specification = '## 具体实施方式\n\n本实施例的壳体、滤芯、方形、风扇和盖板协同工作。'
    const entries = deriveCoverageEntries(CLAIMS_OMNIBUS, specification)
    expect(entries.map(entry => entry.claim_id)).toEqual(['claim_1', 'claim_2', 'claim_3', 'claim_4', 'claim_5'])
    const second = entries.find(entry => entry.claim_id === 'claim_2')
    const fourth = entries.find(entry => entry.claim_id === 'claim_4')
    expect(second?.features).toContain('滤芯')
    expect(second?.features).not.toContain('风扇')
    expect(fourth?.features).toContain('风扇')
    expect(fourth?.features).not.toContain('滤芯')
  })

  it('编号断档仍按共享编号切分，无编号回退仍识别概括引用身份', () => {
    const gap = [
      '1. 一种检测装置，其特征在于，包括壳体。',
      '3. 根据权利要求1至2中任何一项所述的检测装置。',
    ].join('\n')
    expect(splitClaims(gap).map(segment => segment.number)).toEqual([1, 3])
    expect(deriveClaimUnits(gap).map(unit => unit.kind)).toEqual(['independent', 'dependent'])
    const unnumbered = '根据权利要求1所述的检测装置，其特征在于，还包括滤芯。'
    expect(splitClaims(unnumbered)).toEqual([{ number: 1, text: unnumbered }])
    expect(deriveClaimUnits(unnumbered)[0]?.kind).toBe('dependent')
    expect(deriveClaimUnits('一种检测装置，其特征在于，包括壳体。')[0]?.kind).toBe('independent')
  })
})
