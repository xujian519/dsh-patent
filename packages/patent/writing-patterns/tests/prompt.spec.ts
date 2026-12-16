import { describe, expect, it } from 'vitest'
import { renderWritingSkillsSection, WRITING_PATTERNS_EMPTY_PROMPT_TEXT, WRITING_PATTERNS_PROMPT_TEXT } from '../src/prompt.ts'

describe('renderWritingSkillsSection', () => {
  it('returns the empty-index prose without referring to a missing block', () => {
    expect(renderWritingSkillsSection('')).toBe(WRITING_PATTERNS_EMPTY_PROMPT_TEXT)
    expect(renderWritingSkillsSection('')).not.toContain('block below')
  })

  it('fences a block without backticks with three backticks', () => {
    expect(renderWritingSkillsSection('<writing_skills>\n</writing_skills>')).toBe([
      WRITING_PATTERNS_PROMPT_TEXT,
      '',
      '```xml',
      '<writing_skills>',
      '</writing_skills>',
      '```',
    ].join('\n'))
  })

  it('lengthens the fence past any backtick run in the block', () => {
    const text = renderWritingSkillsSection('<writing_skills>\n```\n</writing_skills>')
    expect(text).toContain('\n````xml\n')
    expect(text.endsWith('\n````')).toBe(true)
  })
})
