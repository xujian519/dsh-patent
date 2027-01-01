import { expect, it } from 'vitest'
import { EvidenceEngine } from '@deepseek-ai/dsh-patent-core'
import { createEvaluateEvidenceTool } from '../src/tool/evaluate-evidence.ts'

const signal = new AbortController().signal

it('F-PAT-567：evaluate_evidence 拒绝显式月级或非法申请日/优先权日', async () => {
  const tool = createEvaluateEvidenceTool({ engine: new EvidenceEngine() })
  for (const args of [
    { snippet: 'x', filingDate: '2023-06' },
    { snippet: 'x', priorityDate: '2023年6月' },
    { snippet: 'x', filingDate: '2023-02-30' },
    { snippet: 'x', priorityDate: 'not-a-date' },
  ]) {
    await expect(tool.execute(args, { signal } as never)).rejects.toMatchObject({
      name: 'PatentToolError',
      code: 'invalid_tool_input',
    })
  }
})

it('F-PAT-672：evaluate_evidence 选择公开使用行为关联日期而非报告日期', async () => {
  const tool = createEvaluateEvidenceTool({ engine: new EvidenceEngine() })
  const value = await tool.execute({
    snippet: '检索报告出具于2024年6月1日，记载该产品已于2023年1月10日公开销售。',
    sourceUri: 'pub_use:x',
    filingDate: '2023-06-01',
  }, { signal } as never) as {
    judgment: {
      typeSpecific?: {
        dateDetermination?: { determined: string; isPriorArt: boolean }
        fourElementsCheck?: { timeElement: { met: boolean } }
      }
    }
  }
  expect(value.judgment.typeSpecific?.dateDetermination?.determined).toBe('2023年1月10日')
  expect(value.judgment.typeSpecific?.dateDetermination?.isPriorArt).toBe(true)
  expect(value.judgment.typeSpecific?.fourElementsCheck?.timeElement.met).toBe(true)
})

it('F-PAT-673：evaluate_evidence 从英文公开使用片段提取月份名日期', async () => {
  const tool = createEvaluateEvidenceTool({ engine: new EvidenceEngine() })
  const value = await tool.execute({
    snippet: 'The device was sold on January 15, 2023.',
    sourceUri: 'pub_use:x',
    filingDate: '2023-06-01',
  }, { signal } as never) as {
    judgment: {
      typeSpecific?: {
        dateDetermination?: { determined: string; isPriorArt: boolean }
        fourElementsCheck?: { timeElement: { met: boolean } }
      }
    }
  }
  expect(value.judgment.typeSpecific?.dateDetermination?.determined).toBe('January 15, 2023')
  expect(value.judgment.typeSpecific?.dateDetermination?.isPriorArt).toBe(true)
  expect(value.judgment.typeSpecific?.fourElementsCheck?.timeElement?.met).toBe(true)
})

it('F-PAT-414：evaluate_evidence 归一案件类型并拒绝未知值', async () => {
  const tool = createEvaluateEvidenceTool({ engine: new EvidenceEngine() })
  for (const caseType of [' infringement ', 'INFRINGEMENT', 'ｉｎｆｒｉｎｇｅｍｅｎｔ', '侵权']) {
    const value = await tool.execute({ snippet: 'x', caseType }, { signal } as never) as {
      burden: { standard: string }
    }
    expect(value.burden.standard).toBe('clear_and_convincing')
  }
  for (const caseType of ['infringement_x', '   ', 'constructor']) {
    await expect(tool.execute({ snippet: 'x', caseType }, { signal } as never)).rejects.toMatchObject({
      name: 'PatentToolError',
      code: 'invalid_tool_input',
    })
  }
})
