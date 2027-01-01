import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { analyzeDocumentText } from '../src/document-analysis.ts'

describe('analyzeDocumentText', () => {
  it('analyzes sections, claims, references, and numbering without losing source text', () => {
    const content = [
      '前言说明',
      '# 权利要求书',
      '1. 一种处理方法，包括步骤A。',
      '2. 根据权利要求1所述的处理方法，其特征在于包括步骤B。',
      '4. 根据权利要求2所述的处理方法，其特征在于包括步骤C。',
      '说明书',
      '一、技术领域',
      '本发明涉及数据处理。',
      '[0001] 第一段。',
      '[0002] 第二段。',
      '[0002] 重复编号段。',
      '[0004] 第四段。',
      '说明书摘要',
      '本发明的摘要内容。',
    ].join('\n')
    const analysis = analyzeDocumentText(content)
    expect(analysis.sections.map(section => section.text).join('')).toBe(content)
    expect(analysis.sections.map(section => section.kind)).toEqual([
      'other', 'claims', 'description', 'description', 'abstract',
    ])
    expect(analysis.sections.find(section => section.heading === '技术领域')?.level).toBe(2)
    expect(analysis.claims.map(claim => claim.number)).toEqual([1, 2, 4])
    expect(analysis.claims.map(claim => claim.type)).toEqual(['independent', 'dependent', 'dependent'])
    expect(analysis.claims[1]?.references).toEqual([1])
    expect(analysis.claims[2]?.references).toEqual([2])
    expect(analysis.numberingIssues).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'gap', target: 'claim', value: '4' }),
      expect.objectContaining({ kind: 'duplicate', target: 'paragraph', value: '[0002]' }),
      expect.objectContaining({ kind: 'gap', target: 'paragraph', value: '[0004]' }),
    ]))
    for (const issue of analysis.numberingIssues) {
      expect(issue.offset).toBeGreaterThanOrEqual(0)
      expect(issue.offset).toBeLessThan(content.length)
    }
    expect(analyzeDocumentText('没有可识别标题的段落').sections).toEqual([
      { kind: 'other', start: 0, end: 10, text: '没有可识别标题的段落' },
    ])
    const untitled = analyzeDocumentText('1. 一种装置。\n2. 根据权利要求1所述的装置。')
    expect(untitled.claims.map(claim => claim.number)).toEqual([1, 2])
    expect(untitled.claims.map(claim => claim.type)).toEqual(['independent', 'dependent'])
    expect(analyzeDocumentText('说明书\n1. 步骤一\n2. 步骤二').claims).toEqual([])
  })

  it('handles headings at the start, consecutive headings, CRLF, and empty input', () => {
    expect(analyzeDocumentText('')).toEqual({ sections: [], claims: [], numberingIssues: [], referenceIssues: [] })
    const content = '权利要求书\r\n说明书\r\n实施例：\r\n内容'
    const analysis = analyzeDocumentText(content)
    expect(analysis.sections.map(section => section.kind)).toEqual(['claims', 'description', 'description'])
    expect(analysis.sections[2]).toMatchObject({ heading: '实施例', level: 2 })
    expect(analysis.sections.map(section => section.text).join('')).toBe(content)
  })

  it('parses claim reference ranges and multiple references', () => {
    const content = [
      '权利要求书',
      '1. 一种装置。',
      '2. 根据权利要求1至3所述的装置。',
      '3. 根据权利要求1至200所述的装置。',
      '4. 根据权利要求1或2所述的装置。',
      '5. 根据权利要求1到2所述的装置。',
      '6. 根据权利要求1、2或3所述的装置。',
      '7. 根据权利要求1至3或5所述的装置。',
      '8. 根据权利要求3至1所述的装置。',
      '9. 根据权利要求1至100所述的装置。',
    ].join('\n')
    const analysis = analyzeDocumentText(content)
    expect(analysis.claims[1]?.references).toEqual([1, 2, 3])
    expect(analysis.claims[2]?.references).toEqual([1, 200])
    expect(analysis.claims[3]?.references).toEqual([1, 2])
    expect(analysis.claims[4]?.references).toEqual([1, 2])
    expect(analysis.claims[5]?.references).toEqual([1, 2, 3])
    expect(analysis.claims[6]?.references).toEqual([1, 2, 3, 5])
    expect(analysis.claims[7]?.references).toEqual([1, 3])
    expect(analysis.claims[8]?.references).toEqual(
      Array.from({ length: 100 }, (_, index) => index + 1),
    )
    expect(analysis.claims[0]?.type).toBe('independent')
    expect(analysis.claims.slice(1).every(claim => claim.type === 'dependent')).toBe(true)
    expect(analysis.referenceIssues).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'range-too-wide', claimNumber: 3, raw: '1至200' }),
      expect.objectContaining({
        kind: 'unresolved-reference', claimNumber: 3, raw: '1至200', references: [200],
        message: 'Claim 3 references missing claim 200',
      }),
      expect.objectContaining({ kind: 'reversed-range', claimNumber: 8, raw: '3至1' }),
    ]))
    const tooWide = analysis.referenceIssues.find(issue => issue.kind === 'range-too-wide')
    expect(tooWide?.references).toEqual([1, 200])
    expect(content.slice((tooWide?.offset ?? 0), (tooWide?.offset ?? 0) + (tooWide?.raw.length ?? 0))).toBe('1至200')
  })

  it('F-PAT-167：畸形引用仍保持从属并报告诊断', () => {
    const content = [
      '权利要求书',
      '1. 一种装置。',
      '2. 根据权利要求3至1所述的装置。',
      '3. 根据权利要求10000000000000000所述的装置。',
      '4. 根据权利要求1至3或200所述的装置。',
      '5. 根据权利要求5所述的装置。',
      '6. 根据权利要求中任一项所述的装置。',
      '7. 根据权利要求8所述的装置。',
      '8. 根据权利要求1至3所述的装置。',
    ].join('\n')
    const analysis = analyzeDocumentText(content)
    expect(analysis.claims.map(claim => claim.type)).toEqual([
      'independent', 'dependent', 'dependent', 'dependent', 'dependent', 'dependent', 'dependent', 'dependent',
    ])
    expect(analysis.claims.map(claim => claim.references)).toEqual([
      [], [1, 3], [], [1, 2, 3, 200], [5], [], [8], [1, 2, 3],
    ])
    expect(analysis.claims[0]?.references).toEqual([])
    expect(analysis.referenceIssues).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'reversed-range', claimNumber: 2, raw: '3至1', references: [1, 3],
        message: 'Claim reference range 3至1 is descending',
      }),
      expect.objectContaining({
        kind: 'unresolved-reference', claimNumber: 3, raw: '10000000000000000', references: [],
      }),
      expect.objectContaining({
        kind: 'unresolved-reference', claimNumber: 4, raw: '200', references: [200],
        message: 'Claim 4 references missing claim 200',
      }),
      expect.objectContaining({
        kind: 'unresolved-reference', claimNumber: 5, raw: '5', references: [5],
        message: 'Claim 5 references itself',
      }),
      expect.objectContaining({
        kind: 'unresolved-reference', claimNumber: 6, references: [],
      }),
      expect.objectContaining({
        kind: 'unresolved-reference', claimNumber: 7, raw: '8', references: [8],
        message: 'Claim 7 references later claim 8',
      }),
    ]))
    for (const issue of analysis.referenceIssues) {
      expect(issue.offset).toBeGreaterThanOrEqual(0)
      expect(issue.offset + issue.raw.length).toBeLessThanOrEqual(content.length)
    }
  })

  it('F-PAT-167 复核：独立权项正文中的交叉引用不改变权项类型', () => {
    const content = [
      '权利要求书',
      '1. 一种装置。',
      '2. 一种制造权利要求1所述装置的方法，包括步骤。',
      '3. 依据权利要求1所述的装置。',
      '4. 同权利要求1所述的装置。',
      '5. 根据权利要求1–2所述的装置。',
    ].join('\n')
    const analysis = analyzeDocumentText(content)
    expect(analysis.claims.map(claim => claim.type)).toEqual([
      'independent', 'independent', 'dependent', 'dependent', 'dependent',
    ])
    expect(analysis.claims[1]?.references).toEqual([1])
    expect(analysis.claims[4]?.references).toEqual([1, 2])
    expect(analysis.referenceIssues).toEqual([])
  })

  it('F-PAT-167：合法的自引用之外引用与范围不产生引用问题', () => {
    const content = [
      '权利要求书',
      '1. 一种装置。',
      '2. 根据权利要求1所述的装置。',
      '3. 根据权利要求1至2所述的装置。',
    ].join('\n')
    const analysis = analyzeDocumentText(content)
    expect(analysis.referenceIssues).toEqual([])
    expect(analysis.claims.map(claim => claim.type)).toEqual(['independent', 'dependent', 'dependent'])
  })

  it('F-PAT-167：引用多个在后权项时合并为同一条诊断', () => {
    const content = [
      '权利要求书',
      '1. 一种装置。',
      '2. 根据权利要求3至4所述的装置。',
      '3. 一种方法。',
      '4. 一种方法。',
    ].join('\n')
    const analysis = analyzeDocumentText(content)
    expect(analysis.referenceIssues).toContainEqual(expect.objectContaining({
      kind: 'unresolved-reference',
      claimNumber: 2,
      references: [3, 4],
      message: 'Claim 2 references later claims 3、4',
    }))
  })

  it('reports malformed, out-of-order, duplicate, and leading-gap numbering', () => {
    const analysis = analyzeDocumentText([
      '权利要求书',
      '0. 零号权利要求。',
      '2. 二号权利要求。',
      '2. 重复二号。',
      '5. 五号权利要求。',
      '[0001] 第一段。',
      '[0001] 重复第一段。',
      '[0003] 第三段。',
      '[123] 非法标记。',
    ].join('\n'))
    expect(analysis.numberingIssues).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'malformed', target: 'claim', value: '0' }),
      expect.objectContaining({ kind: 'gap', target: 'claim', value: '2', message: 'Missing claim number(s) 1-1' }),
      expect.objectContaining({ kind: 'duplicate', target: 'claim', value: '2' }),
      expect.objectContaining({ kind: 'gap', target: 'claim', value: '5', message: 'Missing claim number(s) 3-4' }),
      expect.objectContaining({ kind: 'duplicate', target: 'paragraph', value: '[0001]' }),
      expect.objectContaining({ kind: 'gap', target: 'paragraph', value: '[0003]' }),
      expect.objectContaining({ kind: 'malformed', target: 'paragraph', value: '[123]' }),
    ]))
    const outOfOrder = analyzeDocumentText('1. 一。\n3. 三。\n2. 二。')
    expect(outOfOrder.numberingIssues).toContainEqual(expect.objectContaining({
      kind: 'out-of-order',
      target: 'claim',
      value: '2',
    }))
    const leadingGap = analyzeDocumentText('2. 第二项')
    expect(leadingGap.numberingIssues).toContainEqual(expect.objectContaining({
      kind: 'gap',
      target: 'claim',
      value: '2',
      message: 'Missing claim number(s) 1-1',
    }))
  })

  it('handles claims ending at section boundaries and empty claim sections', () => {
    const content = '权利要求书\n说明文字\n1. 第一项\n2. 第二项'
    const claims = analyzeDocumentText(content).claims
    expect(claims.map(claim => claim.text)).toEqual(['1. 第一项', '2. 第二项'])
    expect(analyzeDocumentText('权利要求书').claims).toEqual([])
  })
})

describe('analyzeDocumentText: 安全引用编号', () => {
  it('ignores unsafe claim reference values and ranges', () => {
    const content = [
      '权利要求书',
      '1. 一种装置。',
      '2. 根据权利要求10000000000000000-10000000000000000所述的装置。',
      '3. 根据权利要求10000000000000000所述的装置。',
      '4. 根据权利要求1至3所述的装置。',
      '5. 根据权利要求1-10000000000000000所述的装置。',
      '6. 根据权利要求10000000000000000-1所述的装置。',
    ].join('\n')
    const analysis = analyzeDocumentText(content)
    expect(analysis.claims.map(claim => claim.number)).toEqual([1, 2, 3, 4, 5, 6])
    expect(analysis.claims.map(claim => claim.references)).toEqual([[], [], [], [1, 2, 3], [1], [1]])
    expect(analysis.referenceIssues.filter(issue => issue.claimNumber === 2)).toHaveLength(1)
    expect(analysis.referenceIssues.filter(issue => issue.claimNumber === 3)).toHaveLength(1)
    expect(analysis.referenceIssues.filter(issue => issue.claimNumber === 4)).toEqual([])
    expect(analysis.referenceIssues.filter(issue => issue.claimNumber === 5)).toHaveLength(1)
    expect(analysis.referenceIssues.filter(issue => issue.claimNumber === 6)).toHaveLength(1)
  })

  it('F-PAT-707：2.1 子项不开新权项、不截断父项、不产生伪重复号', () => {
    const content = [
      '权利要求书',
      '1.一种装置，其特征在于，所述装置包括：',
      '2.1 所述壳体上设置有散热孔；',
      '2.1.1 所述散热孔的孔径为 2.1 毫米；',
      '２．１ 全角子项仍留在父项；',
      '2. 根据权利要求１所述的装置，其特征在于，还包括风扇。',
      '10. 一种方法，包括步骤。',
    ].join('\n')
    const analysis = analyzeDocumentText(content)
    expect(analysis.claims.map(claim => claim.number)).toEqual([1, 2, 10])
    expect(analysis.claims.map(claim => claim.type)).toEqual(['independent', 'dependent', 'independent'])
    expect(analysis.claims[0]?.text).toContain('2.1 所述壳体上设置有散热孔；')
    expect(analysis.claims[0]?.text).toContain('2.1.1 所述散热孔的孔径为 2.1 毫米；')
    expect(analysis.claims[0]?.text).toContain('２．１ 全角子项仍留在父项；')
    expect(analysis.claims[0]?.end).toBe(content.indexOf('2. 根据权利要求'))
    expect(analysis.claims[1]?.references).toEqual([1])
    expect(analysis.numberingIssues.filter(issue => issue.target === 'claim')).toEqual([
      expect.objectContaining({ kind: 'gap', value: '10', message: 'Missing claim number(s) 3-9' }),
    ])
  })

  it('F-PAT-707：中文顿号、全角点与无空格写法都识别为顶层权项', () => {
    const content = [
      '1、一种装置。',
      '2．根据权利要求1所述的装置。',
      '3. 根据权利要求1所述的装置。',
      '4．根据权利要求1所述的装置。',
    ].join('\n')
    const analysis = analyzeDocumentText(content)
    expect(analysis.claims.map(claim => claim.number)).toEqual([1, 2, 3, 4])
    expect(analysis.claims.map(claim => claim.type)).toEqual(['independent', 'dependent', 'dependent', 'dependent'])
    expect(analysis.numberingIssues).toEqual([])
  })

  it('does not round unsafe claim line numbers into rounded identities', () => {
    const content = [
      '权利要求书',
      '1. 一种装置。',
      '10000000000000000. 一种方法。',
      '2. 根据权利要求1所述的装置。',
    ].join('\n')
    const analysis = analyzeDocumentText(content)
    expect(analysis.claims.map(claim => claim.number)).toEqual([1, 2])
    expect(analysis.claims[0]?.text).toBe('1. 一种装置。')
  })

  it('terminates on unsafe equal endpoints in a child process', () => {
    const root = resolve(import.meta.dirname, '../../../..')
    const script = 'import { analyzeDocumentText } from \'./packages/patent/patent-writing/src/document-analysis.ts\'; const sep = String.fromCharCode(10); const content = [\'权利要求书\', \'1. 一种装置。\', \'2. 根据权利要求10000000000000000-10000000000000000所述的装置。\'].join(sep); const analysis = analyzeDocumentText(content); console.log(JSON.stringify({ numbers: analysis.claims.map(claim => claim.number), references: analysis.claims.map(claim => claim.references) }))'
    const result = spawnSync(process.execPath, ['--import', 'tsx/esm', '--input-type=module', '-e', script], {
      cwd: root,
      encoding: 'utf8',
      timeout: 15000,
    })
    expect(result.error).toBeUndefined()
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({ numbers: [1, 2], references: [[], []] })
  })
})

describe('analyzeDocumentText: 全角编号', () => {
  it('全角权项号与引用与半角等价，且保留原文', () => {
    const content = ['权利要求书', '１．一种装置。', '２．根据权利要求１所述的装置。'].join('\n')
    const analysis = analyzeDocumentText(content)
    expect(analysis.sections.map(section => section.text).join('')).toBe(content)
    expect(analysis.claims.map(claim => claim.number)).toEqual([1, 2])
    expect(analysis.claims.map(claim => claim.type)).toEqual(['independent', 'dependent'])
    expect(analysis.claims[1]?.references).toEqual([1])
    expect(analysis.claims[0]?.text).toBe('１．一种装置。')
    expect(analysis.numberingIssues).toEqual([])
  })

  it('混合宽度引用与全角段号得到等价结果', () => {
    const mixed = analyzeDocumentText(['权利要求书', '1. 一种装置。', '2. 根据权利要求１所述的装置。'].join('\n'))
    expect(mixed.claims.map(claim => claim.type)).toEqual(['independent', 'dependent'])
    expect(mixed.claims[1]?.references).toEqual([1])
    const paragraphs = analyzeDocumentText([
      '说明书',
      '[０００１] 第一段。',
      '[０００２] 第二段。',
      '[０００２] 重复编号段。',
    ].join('\n'))
    expect(paragraphs.numberingIssues).toEqual([
      expect.objectContaining({ kind: 'duplicate', target: 'paragraph', value: '[0002]' }),
    ])
  })

  it('全角范围引用与全角括号段号', () => {
    const range = analyzeDocumentText(['权利要求书', '1. 一种装置。', '2. 根据权利要求１至３所述的装置。'].join('\n'))
    expect(range.claims[1]?.references).toEqual([1, 2, 3])
    const bracket = analyzeDocumentText(['说明书', '［０００１］ 第一段。'].join('\n'))
    expect(bracket.numberingIssues).toEqual([])
  })
})
