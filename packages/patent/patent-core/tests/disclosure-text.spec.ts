import { describe, expect, it } from 'vitest'

import {
  cleanDisclosureBody,
  extractHeadingSection,
  extractTechnicalSolution,
  resolveInventionTitle,
} from '../src/disclosure-text.ts'

const DISCLOSURE = `# 技术交底书｜PD-0005

## 发明名称
**[P1]** 一种具有微孔二氧化钛陶瓷层的牙种植体及其制备方法。

## 技术方案

### 1. 基体预处理
**[P2]** 将螺纹钛钉经热碱液处理。

### 2. 涂膜
**[P3]** 涂覆钛溶胶。

## 有益效果
附着稳定。
`

describe('disclosure text helpers', () => {
  it('extracts a section up to the next heading of the same level', () => {
    const section = extractHeadingSection(DISCLOSURE, /^技术方案$/u)
    expect(section).toContain('### 1. 基体预处理')
    expect(section).toContain('涂覆钛溶胶')
    expect(section).not.toContain('有益效果')
  })

  it('strips headings, bold markers, and paragraph labels', () => {
    const cleaned = cleanDisclosureBody('## 标题\n**[P1]** 正文。')
    expect(cleaned).toBe('正文。')
  })

  it('prefers the 发明名称 section over a document masthead', () => {
    expect(resolveInventionTitle(DISCLOSURE)).toBe('一种具有微孔二氧化钛陶瓷层的牙种植体及其制备方法')
  })

  it('rejects a masthead when no name section exists', () => {
    expect(resolveInventionTitle('技术交底书｜PD-0005\n正文')).toBe('技术方案')
  })

  it('keeps an explicit title', () => {
    expect(resolveInventionTitle(DISCLOSURE, '一种装置')).toBe('一种装置')
  })

  it('uses the 技术方案 section as the technical solution', () => {
    const solution = extractTechnicalSolution(DISCLOSURE)
    expect(solution).toContain('将螺纹钛钉经热碱液处理')
    expect(solution).not.toContain('## 技术方案')
    expect(solution).not.toContain('[P2]')
  })

  it('falls back to the first line when the 发明名称 section is empty', () => {
    expect(resolveInventionTitle('一种牙种植体\n\n## 发明名称\n\n## 技术方案\n涂覆。')).toBe('一种牙种植体')
  })

  it('rejects a title longer than the allowed length', () => {
    expect(resolveInventionTitle(DISCLOSURE, undefined, 5)).toBe('技术方案')
  })

  it('falls back to the generic title for empty source', () => {
    expect(resolveInventionTitle('')).toBe('技术方案')
  })

  it('ignores a heading without text', () => {
    expect(extractHeadingSection('##\n正文', /^正文$/u)).toBeUndefined()
  })

  it('cleans the whole source when the 技术方案 section is empty', () => {
    const solution = extractTechnicalSolution('## 技术方案\n\n## 有益效果\n附着稳定。')
    expect(solution).toBe('附着稳定。')
  })
})
