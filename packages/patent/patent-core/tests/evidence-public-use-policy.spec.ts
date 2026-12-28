import { expect, it } from 'vitest'
import { EvidenceEngine, createSpan } from '@deepseek-ai/dsh-patent-core'
import { evaluateFourElements } from '../src/evidence/public-use.ts'

function span(overrides: Partial<ReturnType<typeof createSpan>> & { snippet?: string }) {
  return createSpan({ snippet: '', direction: 'neutral', ...overrides })
}

function four(snippet: string, docVersion?: string) {
  return evaluateFourElements(span({ ...(docVersion !== undefined ? { docVersion } : {}), snippet }), docVersion ? '2024-01-01' : undefined)
}

it('F-PAT-669：英文代词 us 不作为美国地点，完整英文国名可识别', () => {
  for (const snippet of [
    'The product was demonstrated at a trade show and open to the public; please contact us for details.',
    'The machine was sold and used by us in the factory, open to visitors.',
    'Please notify us about the sale of the product.',
  ]) {
    expect(four(snippet).placeElement.met).toBe(false)
  }
  for (const snippet of [
    'The device was sold in the United States to the public.',
    'The device was sold in the US to the public.',
    'The device was sold in the U.S. to the public.',
    'The device was sold in the USA to the public.',
  ]) {
    const place = four(snippet).placeElement
    expect(place.met).toBe(true)
    expect(place.detail).toMatch(/境外/)
  }
  const china = four('The device was sold in China to the public.').placeElement
  expect(china.met).toBe(true)
  expect(china.detail).toMatch(/境内/)
  expect(four('The device was not sold in the United States.').placeElement.met).toBe(false)
})

it('F-PAT-670：英文方式指示符识别常见屈折形式且销售不被 trade show 抢走', () => {
  for (const snippet of [
    'The product was manufactured and used in public.',
    'The product was exhibited and published to the public.',
    'The product was sold in China to the public.',
    'The machine was sold to the public at a trade show.',
    'The product was produced and developed in public.',
  ]) {
    expect(four(snippet).methodElement.met).toBe(true)
  }
  const soldAtShow = four('The machine was sold to the public at a trade show.').methodElement
  expect(soldAtShow.detail).toMatch(/销售/)
  const other = four('The product was manufactured and used in public.').methodElement
  expect(other.detail).toMatch(/其他方式/)
  expect(other.detail).toMatch(/需进一步明确/)
  expect(four('The product was publicly shown at the fair, published to the public.').methodElement.met).toBe(true)
})

it('F-PAT-671：可获取性识别 publicly/openly 等副词形式', () => {
  for (const snippet of [
    'The product was publicly available to customers.',
    'The event was openly accessible to everyone.',
    'The design was publicly disclosed at the fair.',
    'The product was available to the public and open to visitors.',
  ]) {
    expect(four(snippet).accessibility.met).toBe(true)
  }
  expect(four('The product was publicly available under a confidentiality agreement.').accessibility.met).toBe(false)
})

it('F-PAT-674：仅对员工/会员/受邀人员开放不构成公众可获取', () => {
  for (const snippet of [
    '2023年1月10日在上海展出，仅对员工开放。',
    '2023年1月10日在上海展出，只向会员开放。',
    'Exhibition on 2023-01-10 in Shanghai, open only to employees.',
    'Exhibition on 2023-01-10 in Shanghai, open only to invited guests.',
    'Exhibition on 2023-01-10 in Shanghai, members only.',
    'Exhibition on 2023-01-10 in Shanghai, by invitation only.',
    'Exhibition on 2023-01-10 in Shanghai, restricted to employees.',
  ]) {
    const result = four(snippet, '2023-01-10')
    expect(result.accessibility.met).toBe(false)
    expect(result.allMet).toBe(false)
  }
  expect(four('2023年1月10日在上海展出，未限制公众，展会向公众开放。', '2023-01-10').accessibility.met).toBe(true)
  expect(four('The exhibition was open to the public, not limited to employees.').accessibility.met).toBe(true)
})

it('F-PAT-675：英文 confidentiality 名词搭配触发保密优先', () => {
  for (const phrase of [
    'under a confidentiality agreement',
    'under a confidentiality obligation',
    'subject to confidentiality terms',
  ]) {
    const snippet = `The exhibition on 2023-01-10 in Shanghai was open to the public ${phrase}.`
    const accessibility = four(snippet).accessibility
    expect(accessibility.met).toBe(false)
    expect(accessibility.detail).toMatch(/存在保密义务/)
  }
  expect(four('The exhibition was open to the public under a non-disclosure agreement.').accessibility.met).toBe(false)
  expect(four('The exhibition was open to the public with no confidentiality obligation.').accessibility.met).toBe(true)
})

it('F-PAT-676：已解除或到期的保密义务不覆盖明确的公众开放', () => {
  expect(four('2023年1月10日在上海展出，保密义务已于2022年解除，展会向公众开放。').accessibility.met).toBe(true)
  expect(four('2023年1月10日在上海展出，保密义务于2022-01-01到期，展会向公众开放。').accessibility.met).toBe(true)
  expect(four('The exhibition on 2023-01-10 in Shanghai was open to the public; the confidentiality obligation expired on 2022-01-01.').accessibility.met).toBe(true)
  expect(four('The exhibition on 2023-01-10 in Shanghai was open to the public after the confidentiality obligation was terminated on 2022-01-01.').accessibility.met).toBe(true)
  expect(four('2023年1月10日在上海展出，保密义务尚未到期，展会向公众开放。').accessibility.met).toBe(false)
  expect(four('2023年1月10日在上海展出，保密义务于2024-01-01到期，展会向公众开放。').accessibility.met).toBe(false)
  expect(four('2023年1月10日在上海展出，部分保密义务已解除，展会向公众开放。').accessibility.met).toBe(false)
  expect(four('The exhibition on 2023-01-10 in Shanghai was open to the public; the confidentiality obligation was partially terminated.').accessibility.met).toBe(false)
  expect(four('The exhibition on 2023-01-10 in Shanghai was open to the public; the confidentiality obligation was not terminated.').accessibility.met).toBe(false)
  expect(four('The exhibition on 2023-01-10 in Shanghai was open to the public; the confidentiality obligation expired in 2022.').accessibility.met).toBe(true)
  const noDate = four('保密义务已解除，展会向公众开放。').accessibility
  expect(noDate.met).toBe(false)
  expect(noDate.detail).toMatch(/无法确认|冲突/)
  const englishNoDate = four('The confidentiality obligation expired on 2022-01-01.').accessibility
  expect(englishNoDate.met).toBe(false)
})

it('F-PAT-677：扩展国内城市并按公开行为分句判定地点，冲突不猜测', () => {
  for (const city of ['杭州', '成都', '南京', '武汉', '香港']) {
    const place = four(`2023年1月10日在${city}公开销售。`).placeElement
    expect(place.met).toBe(true)
    expect(place.detail).toMatch(/境内/)
  }
  for (const snippet of [
    '2023年1月10日在中国提交专利申请，同日在德国慕尼黑公开销售。',
    '2023年1月10日在德国慕尼黑公开销售，同日在中国提交专利申请。',
    '2023年1月10日在中国提交专利申请并在德国慕尼黑公开销售。',
    '2023年1月10日在中国提交专利申请且同日在德国慕尼黑公开销售。',
  ]) {
    const place = four(snippet).placeElement
    expect(place.met).toBe(true)
    expect(place.detail).toMatch(/境外/)
  }
  const conflict = four('2023年1月10日在中国和美国公开销售。').placeElement
  expect(conflict.met).toBe(false)
  expect(conflict.detail).toMatch(/无法确定|同时出现/)
  expect(four('该产品从未在中国境内销售').placeElement.met).toBe(false)
})

it('evaluate_evidence：使用公开文面命中完整四要件', () => {
  const engine = new EvidenceEngine()
  const judgment = engine.judge(
    span({
      sourceUri: 'pub_use:x',
      docVersion: '2023-01-10',
      snippet: 'The device was sold in Hangzhou, China to the public and openly available.',
    }),
  )
  expect(judgment.typeSpecificJudgment?.fourElementsCheck?.allMet).toBe(true)
  expect(judgment.typeSpecificJudgment?.fourElementsCheck?.placeElement.detail).toMatch(/境内/)
})
