import { describe, expect, it, vi } from 'vitest'
import { createDownloadRunnerResolver } from '../src/index.ts'
import type { RunEgo } from '../src/tool/patent-pdf-download.ts'

describe('createDownloadRunnerResolver', () => {
  it('always runs the wired ego runner without probing the host', async () => {
    // 下载通道只认 ego；探测每个下载都跑一次且结果从不使用，已移除。
    const runEgo: RunEgo = vi.fn(async () => ({ items: [] }))
    const resolver = createDownloadRunnerResolver({ runEgo })
    const runner = await resolver()
    expect(runner).toBe(runEgo)
  })
})
