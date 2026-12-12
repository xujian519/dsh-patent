import { describe, expect, it } from 'vitest'
import { scanSectionBodies, sectionBodies } from '../src/draft/sections.ts'

/** 未知标题与重复标题夹在登记章节之间。 */
const SPEC_WITH_ISSUES = [
  '## 技术领域',
  '文本A',
  '## 概述',
  '被丢弃的正文',
  '## 技术领域',
  '文本B',
  '## 背景技术',
  '文本C',
].join('\n')

describe('sectionBodies', () => {
  it('只返回登记的章节；未知标题与重复标题各自结束上一节的正文', () => {
    const sections = sectionBodies(SPEC_WITH_ISSUES)
    expect(sections.map(section => [section.name, section.body])).toEqual([
      ['技术领域', '文本A'],
      ['技术领域', '文本B'],
      ['背景技术', '文本C'],
    ])
  })

  it('标题行带缩进时仍按标题处理，正文保留原始行', () => {
    const sections = sectionBodies(['  ## 技术领域', '  正文', '## 背景技术', '背景'].join('\n'))
    expect(sections.map(section => [section.partId, section.body])).toEqual([
      ['technicalField', '  正文'],
      ['background', '背景'],
    ])
  })
})

describe('scanSectionBodies', () => {
  it('按出现顺序报告未知与重复标题', () => {
    const scan = scanSectionBodies(SPEC_WITH_ISSUES)
    expect(scan.issues).toEqual([
      { kind: 'unknown', title: '概述' },
      { kind: 'duplicate', partId: 'technicalField' },
    ])
  })

  it('levels 限定标题层级：更深的子标题留在正文', () => {
    const text = ['## 具体实施方式', '正文', '### 变形例', '细节', '## 背景技术', '背景'].join('\n')
    const h2 = scanSectionBodies(text, { levels: [2] })
    expect(h2.sections.find(section => section.partId === 'embodiment')?.body).toBe('正文\n### 变形例\n细节')
    // 缺省接受 1..6 级：`### 变形例` 是标题边界，但标题本身未登记。
    const all = scanSectionBodies(text)
    expect(all.sections.find(section => section.partId === 'embodiment')?.body).toBe('正文')
    expect(all.issues).toEqual([{ kind: 'unknown', title: '变形例' }])
  })

  it('stopAt 之后的章节不再扫描', () => {
    const text = ['## 技术领域', '正文', '**警告**', '## 背景技术', '背景'].join('\n')
    const scan = scanSectionBodies(text, { levels: [2], stopAt: '**警告**' })
    expect(scan.sections.map(section => section.partId)).toEqual(['technicalField'])
  })

  it('标题行号按 1 基报告', () => {
    const scan = scanSectionBodies(['## 技术领域', '正文', '## 背景技术'].join('\n'))
    expect(scan.sections.map(section => section.line)).toEqual([1, 3])
  })
})
