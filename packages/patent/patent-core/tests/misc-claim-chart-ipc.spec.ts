import { expect, it } from 'vitest'
import { classifyIpc } from '@deepseek-ai/dsh-patent-core'

it('classifyIpc：同部内多明细域取置信度更高者', () => {
  const results = classifyIpc('医药 药物 剂型 食品 饮料')
  expect(results[0]?.section).toBe('A')
  expect(results[0]?.detail).toBe('A61')
})
