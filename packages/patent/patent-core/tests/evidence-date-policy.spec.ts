import { expect, it } from 'vitest'
import { EvidenceEngine, createSpan } from '@deepseek-ai/dsh-patent-core'
import {
  determinePublicationDate,
  extractDateFromText,
  isPreciseDate,
  parseDateFlexible,
  priorArtReference,
} from '../src/evidence/date.ts'
import { parseRuleSet } from '../src/evidence/rule-set.ts'
import { STANDARD_CLEAR_CONVINCING, STANDARD_PREPONDERANCE } from '../src/evidence/proof-standard.ts'
import type { EvidenceSpan } from '../src/evidence/span.ts'

function span(overrides: Partial<EvidenceSpan> & { snippet?: string }): EvidenceSpan {
  return createSpan({ snippet: '', direction: 'neutral', ...overrides })
}

it('F-PAT-412：英文月份只接受声明名称/缩写，早年份不再映射到 19xx', () => {
  expect(parseDateFlexible('Janx 2, 2023')).toBeNull()
  expect(parseDateFlexible('Marchy 2, 2023')).toBeNull()
  expect(parseDateFlexible('Septe 2, 2023')).toBeNull()
  expect(parseDateFlexible('Sept 2, 2023')?.getUTCFullYear()).toBe(2023)
  expect(parseDateFlexible('September 2, 2023')?.getUTCMonth()).toBe(8)

  const earlyEnglish = parseDateFlexible('Jan 2, 0023')
  expect(earlyEnglish?.getUTCFullYear()).toBe(23)
  expect(earlyEnglish?.getUTCMonth()).toBe(0)
  expect(earlyEnglish?.getUTCDate()).toBe(2)
  expect(parseDateFlexible('0023-01-02')?.getUTCFullYear()).toBe(23)
  expect(parseDateFlexible('0001-01-01')?.getUTCFullYear()).toBe(1)
  expect(parseDateFlexible('0099-12-31')?.getUTCFullYear()).toBe(99)
  expect(parseDateFlexible('0100-12-31')?.getUTCFullYear()).toBe(100)
  expect(parseDateFlexible('2024-02-29')?.getUTCMonth()).toBe(1)
  expect(parseDateFlexible('2023-02-29')).toBeNull()

  expect(isPreciseDate('Janx 2, 2023')).toBe(false)
  expect(isPreciseDate('Jan 2, 2023')).toBe(true)
  const wrong = determinePublicationDate('Janx 2, 2023', undefined, { date: '2023-06-01', basis: 'filing-date' })
  expect(wrong.determined).toBe('unknown')
  expect(wrong.reliability).toBe('low')
  expect(wrong.isPriorArt).toBe(false)
})

it('F-PAT-567：月级申请日/优先权日不能作为现有技术截止日', () => {
  expect(priorArtReference({ filingDate: '2023-06' })).toBeUndefined()
  expect(priorArtReference({ priorityDate: '2023年6月' })).toBeUndefined()
  expect(priorArtReference({ filingDate: '2023-06-01', priorityDate: '2023-01' })).toEqual({
    date: '2023-06-01',
    basis: 'filing-date',
  })
  const engine = new EvidenceEngine()
  const judgment = engine.judge(
    span({ sourceUri: 'web_pub:https://example.com', docVersion: '2023-06-15' }),
    { filingDate: '2023-06' },
  )
  expect(judgment.typeSpecificJudgment?.dateDetermination?.referenceDate).toBeUndefined()
})

it('F-PAT-568：公开使用月级日期在日期认定与四要件中统一按月末比较', () => {
  const engine = new EvidenceEngine()
  const before = engine.judge(
    span({ sourceUri: 'pub_use:x', snippet: '该产品于2023年6月公开使用并销售' }),
    { filingDate: '2023-06-15' },
  )
  const beforeDate = before.typeSpecificJudgment?.dateDetermination
  const beforeTime = before.typeSpecificJudgment?.fourElementsCheck?.timeElement
  expect(beforeDate?.determined).toBe('2023-06-30')
  expect(beforeDate?.isPriorArt).toBe(false)
  expect(beforeTime?.met).toBe(false)

  const after = engine.judge(
    span({ sourceUri: 'pub_use:x', snippet: '该产品于2023年6月公开使用并销售' }),
    { filingDate: '2023-07-01' },
  )
  expect(after.typeSpecificJudgment?.dateDetermination?.determined).toBe('2023-06-30')
  expect(after.typeSpecificJudgment?.dateDetermination?.isPriorArt).toBe(true)
  expect(after.typeSpecificJudgment?.fourElementsCheck?.timeElement.met).toBe(true)

  const docVersion = engine.judge(
    span({ sourceUri: 'pub_use:x', docVersion: '2023-06' }),
    { filingDate: '2023-06-15' },
  )
  expect(docVersion.typeSpecificJudgment?.dateDetermination?.determined).toBe('2023-06-30')
  expect(docVersion.typeSpecificJudgment?.dateDetermination?.isPriorArt).toBe(false)
  expect(docVersion.typeSpecificJudgment?.fourElementsCheck?.timeElement.met).toBe(false)
})

it('F-PAT-672：日期提取优先关联公开使用行为而不是报告/申请日期', () => {
  const reportFirst = '检索报告出具于2024年6月1日，记载该产品已于2023年1月10日公开销售。'
  expect(extractDateFromText(reportFirst)).toBe('2023年1月10日')
  const reportLast = '该产品于2023年1月10日公开销售，检索报告于2024年6月1日出具。'
  expect(extractDateFromText(reportLast)).toBe('2023年1月10日')
  expect(extractDateFromText('申请日为2023年6月1日，公开销售日期为2022年1月10日')).toBe('2022年1月10日')
  expect(extractDateFromText('该产品于2023年1月10日公开销售，并于2023年2月1日再次展出。')).toBe('2023年1月10日')
  expect(extractDateFromText('申请于2023年1月提交')).toBe('2023年1月')
  expect(extractDateFromText('申请于2023年1月提交，存档于2023-02-05')).toBe('2023年1月')
  expect(extractDateFromText('存档于2023-01-05，记录于2023-02-05')).toBe('2023-01-05')
  expect(extractDateFromText('该产品于2023年1月10日公开销售，并于2023年1月10日再次展出。')).toBe('2023年1月10日')

  const engine = new EvidenceEngine()
  const judgment = engine.judge(
    span({ sourceUri: 'pub_use:x', snippet: reportFirst }),
    { filingDate: '2023-06-01' },
  )
  const date = judgment.typeSpecificJudgment?.dateDetermination
  expect(date?.determined).toBe('2023年1月10日')
  expect(date?.isPriorArt).toBe(true)
  expect(judgment.typeSpecificJudgment?.fourElementsCheck?.timeElement.met).toBe(true)
})

it('F-PAT-673：公开使用片段回退识别英文月份名日期', () => {
  expect(extractDateFromText('The device was sold on January 15, 2023.')).toBe('January 15, 2023')
  expect(extractDateFromText('The report was issued on June 1, 2024; the device was sold on January 15, 2023.'))
    .toBe('January 15, 2023')
  expect(extractDateFromText('Published Jan 15, 2023 by the company')).toBe('Jan 15, 2023')
  expect(extractDateFromText('Sold on Sept 15, 2023')).toBe('Sept 15, 2023')
  expect(extractDateFromText('Sold on Janx 15, 2023')).toBe('')
  expect(parseDateFlexible(extractDateFromText('January 15, 2023'))).not.toBeNull()

  const engine = new EvidenceEngine()
  const judgment = engine.judge(
    span({ sourceUri: 'pub_use:x', snippet: 'The device was sold on January 15, 2023.' }),
    { filingDate: '2023-06-01' },
  )
  expect(judgment.typeSpecificJudgment?.dateDetermination?.determined).toBe('January 15, 2023')
  expect(judgment.typeSpecificJudgment?.dateDetermination?.isPriorArt).toBe(true)
  expect(judgment.typeSpecificJudgment?.fourElementsCheck?.timeElement.met).toBe(true)
})

it('F-PAT-680：公开使用四要件未满足的证据不计入证明标准支持力', () => {
  const engine = new EvidenceEngine()
  const insufficient = engine.judge(
    span({
      sourceUri: 'pub_use:customer-list',
      docVersion: 'not-a-date',
      snippet: '该产品已销售。',
      direction: 'supporting',
      claimRefs: ['claim-1'],
      contentHash: 'sha256:abc',
    }),
    { filingDate: '2023-06-01' },
    undefined,
    { integrityVerified: true },
  )
  expect(insufficient.typeSpecificJudgment?.fourElementsCheck?.allMet).toBe(false)
  for (const standard of [STANDARD_PREPONDERANCE, STANDARD_CLEAR_CONVINCING]) {
    const result = engine.assessProofStandard([insufficient], standard)
    expect(result.met).toBe(false)
    expect(result.supportingCount).toBe(0)
    expect(result.gaps.some(gap => gap.includes('四要件'))).toBe(true)
  }
  const partiallyMet = engine.judge(
    span({
      sourceUri: 'pub_use:x',
      docVersion: '2023-01-10',
      snippet: '2023年1月10日该产品在上海公开销售',
      direction: 'supporting',
      claimRefs: ['claim-1'],
    }),
    { filingDate: '2023-06-01' },
  )
  expect(partiallyMet.typeSpecificJudgment?.fourElementsCheck?.allMet).toBe(true)
  expect(engine.assessProofStandard([partiallyMet], STANDARD_PREPONDERANCE).met).toBe(true)
})

it('F-PAT-681：畸形 check.conditions 产生警告并跳过规则，合法空数组/缺省保持语义', () => {
  const header = `
rules:
  - ruleId: EVI-200
    name: 坏条件规则
    action: block
    evidenceType: general
    check:
      type: custom
      method: conditional
      conditions: 123
`
  const engine = new EvidenceEngine(header)
  expect(engine.getWarnings().some(w => w.includes('EVI-200') && w.includes('conditions'))).toBe(true)
  expect(engine.getRules().some(r => r.ruleId === 'EVI-200')).toBe(false)
  expect(engine.judge(span({ snippet: 'x', sourceUri: 'web:https://example.com' })).rulesApplied).toEqual([])

  for (const raw of ['conditions: null', 'conditions: public_use_time_available', 'conditions:\n        - valid\n        - 123', 'conditions:\n        - ""']) {
    const yaml = `
rules:
  - ruleId: EVI-201
    name: 坏条件规则
    evidenceType: general
    check:
      type: custom
      method: conditional
      ${raw}
`
    const parsed = parseRuleSet(yaml, '<inline>')
    expect(parsed.warnings.some(w => w.includes('EVI-201') && w.includes('conditions'))).toBe(true)
    expect(parsed.ruleSet?.rules.find(r => r.ruleId === 'EVI-201')).toBeUndefined()
  }

  const omitted = parseRuleSet(`
rules:
  - ruleId: EVI-202
    name: 缺省条件规则
    evidenceType: general
    check:
      type: custom
      method: conditional
`, '<inline>')
  expect(omitted.warnings).toEqual([])
  expect(omitted.ruleSet?.rules[0]?.check?.conditions).toBeUndefined()

  const empty = parseRuleSet(`
rules:
  - ruleId: EVI-203
    name: 显式空条件规则
    evidenceType: general
    check:
      type: custom
      method: conditional
      conditions: []
`, '<inline>')
  expect(empty.warnings).toEqual([])
  expect(empty.ruleSet?.rules[0]?.check?.conditions).toEqual([])

  const valid = parseRuleSet(`
rules:
  - ruleId: EVI-204
    name: 合法条件规则
    evidenceType: general
    check:
      type: custom
      method: conditional
      conditions:
        - public_use_time_available
`, '<inline>')
  expect(valid.warnings).toEqual([])
  expect(valid.ruleSet?.rules[0]?.check?.conditions).toEqual(['public_use_time_available'])
})
