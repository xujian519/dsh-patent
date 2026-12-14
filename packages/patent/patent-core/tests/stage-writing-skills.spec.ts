import { describe, expect, it } from 'vitest'
import { withStageWritingSkills } from '../src/prompt-hygiene.ts'

describe('withStageWritingSkills', () => {
  it('没有提供者时保持原提示词', () => {
    expect(withStageWritingSkills('正文', undefined, 'claim_strategy')).toBe('正文')
  })

  it('提供非空文本时追加本阶段写作模式并裁剪首尾空白', () => {
    const seen: string[] = []
    const provider = {
      writingSkillsForStage: (stageId: string) => {
        seen.push(stageId)
        return '  <skill id="wp-claim-dependent-layering">从权分层</skill>  '
      },
    }
    expect(withStageWritingSkills('正文', provider, 'draft_review')).toBe(
      '正文\n\n【本阶段写作模式】\n<skill id="wp-claim-dependent-layering">从权分层</skill>',
    )
    expect(seen).toEqual(['draft_review'])
  })

  it('提供者缺省回调或返回空白时保持原提示词', () => {
    expect(withStageWritingSkills('正文', {}, 'claim_strategy')).toBe('正文')
    expect(withStageWritingSkills('正文', { writingSkillsForStage: () => undefined }, 'claim_strategy')).toBe('正文')
    expect(withStageWritingSkills('正文', { writingSkillsForStage: () => '   ' }, 'claim_strategy')).toBe('正文')
  })
})
