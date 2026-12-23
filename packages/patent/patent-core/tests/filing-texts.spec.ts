import { describe, expect, it } from 'vitest'
import { filingTextsFromDraft, type SpecDraft } from '@deepseek-ai/dsh-patent-core'

function specDraft(): SpecDraft {
  return {
    meta: {
      caseNumber: 'CN2026-0001',
      title: '一种示例装置',
      applicant: '示例申请人',
      inventor: '示例发明人',
      agent: '示例代理机构',
      date: '2026-10-09',
    },
    claims: ['一种示例装置，其特征在于，包括示例部件。'],
    abstract: ['本发明公开一种示例装置。'],
    figureFiles: ['fig1.svg', 'fig2.svg'],
    sections: {
      technicalField: [{ kind: 'paragraph', text: '本发明属于示例技术领域。' }],
      background: [{ kind: 'paragraph', text: '现有技术存在示例问题。' }],
      summary: [{ kind: 'paragraph', text: '本发明提供一种示例装置。' }],
      drawingDescriptions: [{ kind: 'list', items: ['整体结构示意图', '剖视示意图'] }],
      embodiment: [{ kind: 'paragraph', text: '下面结合附图说明。' }],
    },
  }
}

describe('filingTextsFromDraft', () => {
  it('projects paragraph blocks and numbered figure lists in drawingDescriptions', () => {
    const draft = specDraft()
    draft.sections.drawingDescriptions = [
      { kind: 'paragraph', text: '本申请共两幅附图。' },
      { kind: 'list', items: ['整体结构示意图', '剖视示意图'] },
    ]
    const { text } = filingTextsFromDraft(draft)
    expect(text).toContain('### 附图说明')
    expect(text).toContain('本申请共两幅附图。')
    expect(text).toContain('图1为整体结构示意图；')
    expect(text).toContain('图2为剖视示意图。')
  })

  it('projects a drawingDescriptions table block as a numbered caption', () => {
    const draft = specDraft()
    draft.sections.drawingDescriptions = [
      { kind: 'list', items: ['整体结构示意图', '剖视示意图'] },
      { kind: 'table', name: '附图清单', header: ['图号'], rows: [['图1']] },
    ]
    const { text } = filingTextsFromDraft(draft)
    expect(text).toContain('表 1 · 附图清单')
    expect(text).not.toContain('图号')
  })

  it('omits the drawingDescriptions heading when the draft has no figures', () => {
    const draft = specDraft()
    draft.figureFiles = []
    draft.sections.drawingDescriptions = []
    expect(filingTextsFromDraft(draft).text).not.toContain('### 附图说明')
  })

  it('projects paragraph, list, and table blocks in non-drawing sections', () => {
    const draft = specDraft()
    draft.sections.embodiment = [
      { kind: 'paragraph', text: '下面结合附图说明。' },
      { kind: 'list', items: ['实施方式一', '实施方式二'] },
      { kind: 'table', name: '参数表', header: ['参数'], rows: [['长度']] },
    ]
    const { text } = filingTextsFromDraft(draft)
    expect(text).toContain('下面结合附图说明。')
    expect(text).toContain('实施方式一')
    expect(text).toContain('表 1 · 参数表')
  })
})
