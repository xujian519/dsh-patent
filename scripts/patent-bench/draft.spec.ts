import { describe, expect, it } from 'vitest'

import { buildRepairPrompt, collectRepairIssues, extractDeliverableParts } from './draft.ts'

/** A Chinese deliverable with all three invention-summary elements. */
const DELIVERABLE = [
  '# 说明书摘要',
  '本发明公开一种检测装置。',
  '',
  '# 权利要求书',
  '1. 一种检测装置，其特征在于，包括壳体。',
  '2. 根据权利要求 1 所述的检测装置，其特征在于，所述盖体与所述壳体连接。',
  '',
  '# 说明书',
  '## 一种检测装置',
  '## 技术领域',
  '本发明涉及一种检测装置。',
  '## 背景技术',
  '现有检测装置精度不足。',
  '## 发明内容',
  '本发明要解决现有检测装置精度不足的技术问题。',
  '本发明提供一种检测装置。',
  '本发明的有益效果是：与现有技术相比，检测精度提高20%。',
  '## 附图说明',
  '图1是本发明实施例的结构示意图。',
  '## 具体实施方式',
  '实施例1：如图1所示，本实施例提供一种检测装置，包括壳体。',
].join('\n')

describe('extractDeliverableParts', () => {
  it('reads the title, abstract and claims from a Chinese deliverable', () => {
    const parts = extractDeliverableParts(DELIVERABLE)
    expect(parts.title).toBe('一种检测装置')
    expect(parts.abstract).toContain('本发明公开一种检测装置')
    expect(parts.claims).toContain('1. 一种检测装置')
  })

  it('reads a bold title line after the specification heading', () => {
    const parts = extractDeliverableParts('# 说明书\n**一种检测装置**\n## 技术领域\n本发明涉及一种检测装置。')
    expect(parts.title).toBe('一种检测装置')
  })
})

describe('collectRepairIssues', () => {
  it('reports a claim term without antecedent basis', () => {
    const issues = collectRepairIssues(DELIVERABLE)
    const antecedent = issues.find(issue => issue.rule === 'antecedent-basis')
    expect(antecedent?.source).toBe('claims')
    expect(antecedent?.message).toContain('盖体')
  })

  it('reports a summary missing beneficial effects', () => {
    const text = DELIVERABLE.replace('本发明的有益效果是：与现有技术相比，检测精度提高20%。\n', '')
    const issues = collectRepairIssues(text)
    expect(issues.some(issue => issue.rule === 'invention_content_elements' && issue.message.includes('有益效果'))).toBe(true)
  })

  it('returns no issue for a clean deliverable', () => {
    const text = DELIVERABLE.replace('所述盖体与所述壳体连接', '所述壳体为金属')
    expect(collectRepairIssues(text)).toEqual([])
  })

  it('reports an abstract keyword line for repair even after a blank line', () => {
    for (const inserted of ['本发明公开一种检测装置。\n关键词：检测', '本发明公开一种检测装置。\n\n关键词：检测']) {
      const text = DELIVERABLE.replace('本发明公开一种检测装置。', inserted)
      const issues = collectRepairIssues(text)
      expect(issues.some(issue => issue.rule === 'abstract_keyword_line')).toBe(true)
    }
  })

  it('skips an English deliverable because the P0 checks are Chinese-only', () => {
    const english = [
      '# TRAINING PANT WITH CONTROLLED-OPENING SIDE SEAM',
      '## CLAIMS',
      '1. An infant training pant comprising a side seam.',
      '## SUMMARY OF THE INVENTION',
      'There is provided an infant training pant.',
    ].join('\n')
    expect(collectRepairIssues(english)).toEqual([])
  })
})

describe('buildRepairPrompt', () => {
  it('names the file and every issue', () => {
    const prompt = buildRepairPrompt('/tmp/PD-0005.md', [
      { source: 'claims', rule: 'antecedent-basis', severity: 'error', message: '「所述盖体」缺少在先引入' },
      { source: 'specification', rule: 'invention_content_elements', severity: 'error', message: '「发明内容」未写明有益效果' },
    ])
    expect(prompt).toContain('/tmp/PD-0005.md')
    expect(prompt).toContain('antecedent-basis')
    expect(prompt).toContain('「所述盖体」缺少在先引入')
    expect(prompt).toContain('发明内容')
    expect(prompt).toContain('不写关键词行')
  })
})
