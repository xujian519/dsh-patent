import { expect, it } from 'vitest'
import {
  extractLawReferences,
  parseLawReference,
  scanUnrecognizedCitations,
} from '../src/reference.ts'

it('F-PAT-720：紧凑引用不因非法款号或紧邻中文回退成有效前缀', () => {
  expect(parseLawReference('A22.3')).toMatchObject({ article: 22, paragraph: 3 })
  expect(parseLawReference('A22.10')).toMatchObject({ article: 22, paragraph: 10 })
  expect(parseLawReference('A22')).toMatchObject({ article: 22 })
  for (const text of ['A22.3.1', 'A22.3.1.2', 'A22.123', 'A22.999', 'A22.0']) {
    expect(parseLawReference(text), text).toBeNull()
    expect(extractLawReferences(text), text).toEqual([])
    expect(scanUnrecognizedCitations(text, []), text).not.toEqual([])
  }
  expect(extractLawReferences('依据A22.3的规定')).toEqual([])
  expect(scanUnrecognizedCitations('依据A22.3的规定', [])).not.toEqual([])
  expect(extractLawReferences('依据A22.10的规定')).toEqual([])
  for (const ending of ['A22.3。', 'A22.3、', 'A22.3 ', '“A22.3”']) {
    expect(extractLawReferences(ending)).toHaveLength(1)
  }
  expect(extractLawReferences('A22.3、A22.10、A22')).toHaveLength(3)
  expect(extractLawReferences('A4纸与XA22')).toEqual([])
})

it('F-PAT-725：指南节引用拒绝拉丁后缀与多重点段而不截断为有效节', () => {
  for (const suffix of ['A', 'a', 'abc', 'X1', '_1']) {
    const text = `依据审查指南第一部分第一章4.2${suffix}的规定`
    expect(parseLawReference(`审查指南第一部分第一章4.2${suffix}`), text).toBeNull()
    expect(extractLawReferences(text), text).toEqual([])
    expect(scanUnrecognizedCitations(text, []), text).not.toEqual([])
  }
  expect(extractLawReferences('审查指南第一部分第一章4.2..1')).toEqual([])
  expect(scanUnrecognizedCitations('审查指南第一部分第一章4.2..1', [])).not.toEqual([])
  for (const text of [
    '审查指南第一部分第一章4.2',
    '审查指南第一部分第一章4.2.1.1',
    '审查指南第一部分第一章4.2所示',
    '审查指南第一部分第一章4.2节',
    '审查指南第一部分第一章4.2.',
  ]) {
    const refs = extractLawReferences(text)
    expect(refs, text).toHaveLength(1)
    expect(parseLawReference(text.replace(/所示|节|。|\.$/, '')), text).not.toBeNull()
  }
})

it('F-PAT-727：正式法条引用拒绝 ASCII 后缀与继续数字链', () => {
  for (const text of [
    '专利法第22条A',
    '专利法第22条abc',
    '专利法第22条_x',
    '专利法第22条22',
    '专利法第22条第3款abc',
    '专利法第22条第3款A项',
    '专利法第22条第3款_x',
  ]) {
    expect(parseLawReference(text), text).toBeNull()
    expect(extractLawReferences(text), text).toEqual([])
    expect(scanUnrecognizedCitations(text, []), text).not.toEqual([])
  }
  expect(extractLawReferences('依据专利法第22条规定')).toHaveLength(1)
  expect(extractLawReferences('依据专利法第22条第3款第2项')).toHaveLength(1)
})
