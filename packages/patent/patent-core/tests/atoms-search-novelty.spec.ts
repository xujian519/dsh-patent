import { expect, it, vi } from 'vitest'
import { StageCancelledError, registerBuiltinAtoms, type StageProvider } from '@deepseek-ai/dsh-patent-core'
import { CompareHandler, NoveltyHandler } from '../src/atoms/handlers/builtin/compare.ts'
import { KeywordsHandler, SearchHandler, searchAtom } from '../src/atoms/handlers/builtin/search.ts'

registerBuiltinAtoms()

it('search：空结果与长查询摘要截断', async () => {
  const h = new SearchHandler()
  const empty = await h.execute({ state: { query: 'x' }, provider: { search: async () => [] } })
  expect(String(empty.search_summary)).toMatch(/未检索到相关文献/)

  const longQuery = '长'.repeat(100)
  const withDocs = await h.execute({
    state: { query: longQuery },
    provider: { search: async () => [{ title: 't', url: 'https://example.com' }] },
  })
  expect(String(withDocs.search_summary)).toContain('…')
  expect(String(withDocs.search_summary)).toMatch(/检索到 1 篇/)

  const emptyLong = await h.execute({ state: { query: longQuery }, provider: { search: async () => [] } })
  expect(String(emptyLong.search_summary)).toContain('…')
})

it('search：摘要携带命中详情，并与调用方提供的证据合并去重', async () => {
  const h = new SearchHandler()
  const out = await h.execute({
    state: {
      query: '阀体',
      prior_art: [{ title: '调用方证据', url: 'https://example.com/same', publicationDate: '2022-01-01' }],
    },
    provider: {
      search: async () => [
        { title: '调用方证据', url: 'https://example.com/same' },
        { title: '检索命中', publicationDate: '2023-01-01', snippet: '摘要片段' },
      ],
    },
  })
  expect(out.prior_art).toHaveLength(2)
  expect(out.prior_art).toMatchObject([{ title: '调用方证据' }, { title: '检索命中' }])
  const summary = String(out.search_summary)
  expect(summary).toContain('检索到 2 篇相关文献')
  expect(summary).toContain('连同调用方提供的 1 篇，共 2 篇')
  expect(summary).toContain('- D1 调用方证据')
  expect(summary).toContain('- D2 检索命中｜公开日 2023-01-01')
  expect(summary).toContain('摘要片段')
})

it('search：调用方证据是声明的输入键（handler 会读取并合并 state.prior_art）', () => {
  expect(searchAtom.inputSchema).toContain('prior_art')
})

it('search：非对象条目与缺失元数据仍能渲染并去重', async () => {
  const h = new SearchHandler()
  const out = await h.execute({
    state: {
      query: '阀体',
      prior_art: [
        '调用方纯文本',
        { publicationDate: '2023-01-01', dLabel: 5 },
        { title: '格式错误的标号', dLabel: 'X' },
        { title: '带标号', dLabel: 'D9' },
        { title: '无元数据' },
      ],
    },
    provider: {
      search: async () => [
        { title: '检索命中', snippet: '摘要'.repeat(200) },
        { title: '' },
      ],
    },
  })
  const summary = String(out.search_summary)
  expect(summary).toContain('- D1 调用方纯文本')
  expect(summary).toContain('- D2 #2')
  expect(summary).toContain('- D3 格式错误的标号')
  expect(summary).toContain('- D9 带标号')
  expect(summary).toContain('- D5 无元数据')
  expect(summary).toContain('- D6 检索命中')
  expect(summary).toContain('- D7 #7')
  expect(summary).toContain('…')
  expect(out.prior_art).toHaveLength(7)
})

it('search：检索抛 Error 与非 Error 均降级', async () => {
  const h = new SearchHandler()
  const err = await h.execute({ state: { query: 'x' }, provider: { search: async () => { throw new Error('net') } } })
  expect(String(err._error)).toMatch(/检索失败: net/)
  const nonErr = await h.execute({ state: { query: 'x' }, provider: { search: async () => { throw 'boom' } } })
  expect(String(nonErr._error)).toMatch(/检索失败: boom/)
})

it('search：已取消的信号不发起检索', async () => {
  const controller = new AbortController()
  controller.abort()
  let calls = 0
  await expect(new SearchHandler().execute({
    state: { query: 'x' },
    provider: { search: async () => { calls += 1; return [] } },
    signal: controller.signal,
  })).rejects.toMatchObject({ name: 'StageCancelledError', stageId: 'search' })
  expect(calls).toBe(0)
})

it('search：执行中取消与 AbortError 均传播为类型化取消，不降级', async () => {
  const h = new SearchHandler()
  const controller = new AbortController()
  const pending = h.execute({
    state: { query: 'x' },
    provider: {
      search: () => new Promise<never>((_resolve, reject) => {
        controller.signal.addEventListener('abort', () => { reject(new Error('aborted')) }, { once: true })
      }),
    },
    signal: controller.signal,
  })
  controller.abort()
  await expect(pending).rejects.toMatchObject({ name: 'StageCancelledError', stageId: 'search' })

  await expect(h.execute({
    state: { query: 'x' },
    provider: { search: async () => { throw new DOMException('aborted', 'AbortError') } },
  })).rejects.toBeInstanceOf(StageCancelledError)
  await expect(h.execute({
    state: { query: 'x' },
    provider: { search: async () => { throw new StageCancelledError('inner') } },
  })).rejects.toMatchObject({ name: 'StageCancelledError', stageId: 'inner' })
})

it('search：未配置覆盖度时只跑一轮，摘要与引入多轮前一致', async () => {
  const h = new SearchHandler()
  const search = vi.fn(async () => [{ title: 't', url: 'https://example.com' }])
  const out = await h.execute({ state: { query: '阀体', max_results: '3' }, provider: { search } })
  expect(search).toHaveBeenCalledTimes(1)
  expect(search).toHaveBeenCalledWith('阀体', { maxResults: 3 })
  expect(out.search_coverage_assessed).toBe(false)
  expect(out.search_coverage_passed).toBe(true)
  expect(out.search_rounds).toHaveLength(1)
  // 摘要不追加覆盖度段：未配置门槛时保持单轮检索的原文。
  expect(String(out.search_summary)).toBe('检索到 1 篇相关文献（查询: 阀体）\n- D1 t｜https://example.com')
})

it('search：首轮达标即停，不空转后续轮次', async () => {
  const h = new SearchHandler()
  const search = vi.fn(async () => [
    { title: 'battery thermal', url: 'https://patents.google.com/patent/US1', publicationDate: '2020-01-01', assignee: 'A' },
    { title: 'battery thermal 2', url: 'https://patents.google.com/patent/CN1', publicationDate: '2021-01-01', assignee: 'B' },
  ])
  const out = await h.execute({
    state: { query: 'battery thermal', search_max_rounds: '3', coverage_threshold: '2' },
    provider: { search },
  })
  expect(search).toHaveBeenCalledTimes(1)
  expect(out.search_coverage_passed).toBe(true)
  expect(out.search_coverage_assessed).toBe(true)
  const summary = String(out.search_summary)
  expect(summary).toContain('检索覆盖度：4/4 维达标；门槛 2')
  expect(summary).toContain('- 第 1 轮：battery thermal → 2 篇（新增 2）')
  expect(summary).not.toContain('- 第 2 轮')
})

it('search：不达标时换查询跑到硬上限，并逐轮记入摘要', async () => {
  const h = new SearchHandler()
  const seen: string[] = []
  const search = vi.fn(async (query: string) => {
    seen.push(query)
    const url = query.includes('pump')
      ? 'https://patents.google.com/patent/CN1'
      : `https://patents.google.com/patent/US${seen.length}`
    return [{ title: 'battery thermal', url }]
  })
  const out = await h.execute({
    state: {
      query: 'battery thermal',
      keywords: ['battery thermal cooling', 'battery thermal pump'],
      search_max_rounds: '3',
      coverage_threshold: '3',
    },
    provider: { search },
  })
  expect(seen).toEqual(['battery thermal', 'battery thermal cooling', 'battery thermal pump'])
  expect(out.search_rounds).toHaveLength(3)
  expect(out.search_coverage_passed).toBe(false)
  expect(out.search_coverage_missing).toEqual([])
  const summary = String(out.search_summary)
  expect(summary).toContain('未评估：时间跨度、申请人')
  expect(summary).toContain('- 第 1 轮：battery thermal → 1 篇（新增 1）')
  expect(summary).toContain('- 第 2 轮：battery thermal cooling → 1 篇（新增 1）')
  expect(summary).toContain('- 第 3 轮：battery thermal pump → 1 篇（新增 1）')
  expect(summary).toContain('缺失：无')
})

it('search：没有可用换查询时提前停，不重复同一查询', async () => {
  const h = new SearchHandler()
  const search = vi.fn(async () => [])
  const out = await h.execute({
    state: { query: 'battery', search_max_rounds: '3', coverage_threshold: '2' },
    provider: { search },
  })
  expect(search).toHaveBeenCalledTimes(1)
  expect(out.search_rounds).toHaveLength(1)
  expect(out.search_coverage_passed).toBe(false)
})

it('search：后续轮失败保留已有命中，不整体降级', async () => {
  const h = new SearchHandler()
  let round = 0
  const out = await h.execute({
    state: {
      query: 'battery thermal',
      keywords: ['battery thermal cooling'],
      search_max_rounds: '3',
      coverage_threshold: '3',
    },
    provider: {
      search: async () => {
        round += 1
        if (round === 2) throw new Error('timeout')
        return [{ title: 'battery thermal', url: 'https://patents.google.com/patent/US1' }]
      },
    },
  })
  expect(out._error).toBeUndefined()
  expect(out.prior_art).toHaveLength(1)
  expect(out.search_rounds).toHaveLength(2)
  expect(out.search_rounds).toMatchObject([{ round: 1 }, { round: 2, error: 'timeout' }])
  expect(String(out.search_summary)).toContain('第 2 轮检索失败，保留已有 1 篇命中')
})

it('search：首轮失败在开启覆盖度时仍降级', async () => {
  const h = new SearchHandler()
  const out = await h.execute({
    state: { query: 'battery thermal', search_max_rounds: '3', coverage_threshold: '2' },
    provider: { search: async () => { throw new Error('net') } },
  })
  expect(String(out._error)).toMatch(/检索失败: net/)
})

it('search：字符串 keywords 按词拆成后续轮次候选', async () => {
  const h = new SearchHandler()
  const seen: string[] = []
  const search = vi.fn(async (query: string) => {
    seen.push(query)
    return [{ title: 'battery thermal', url: `https://patents.google.com/patent/US${seen.length}` }]
  })
  await h.execute({
    state: {
      query: 'battery thermal',
      keywords: 'battery thermal cooling',
      search_max_rounds: '2',
      coverage_threshold: '3',
    },
    provider: { search },
  })
  expect(seen).toEqual(['battery thermal', 'battery'])
})

it('search：与基础查询相同或重复的 keywords 不产生新轮次', async () => {
  const h = new SearchHandler()
  const seen: string[] = []
  const search = vi.fn(async (query: string) => {
    seen.push(query)
    return [{ title: 'battery thermal', url: `https://patents.google.com/patent/US${seen.length}` }]
  })
  await h.execute({
    state: {
      query: 'battery thermal',
      keywords: ['', 'battery thermal', 'battery thermal', 'battery thermal cooling'],
      search_max_rounds: '3',
      coverage_threshold: '3',
    },
    provider: { search },
  })
  expect(seen).toEqual(['battery thermal', 'battery thermal cooling', 'battery'])
})

it('search：子句分隔符也生成上位查询候选', async () => {
  const h = new SearchHandler()
  const seen: string[] = []
  const search = vi.fn(async (query: string) => {
    seen.push(query)
    return [{ title: 'battery thermal', url: `https://patents.google.com/patent/US${seen.length}` }]
  })
  await h.execute({
    state: {
      query: 'battery thermal，cooling pump',
      search_max_rounds: '2',
      coverage_threshold: '4',
    },
    provider: { search },
  })
  expect(seen).toEqual(['battery thermal，cooling pump', 'battery thermal，cooling'])
})

it('search：跨轮重复命中只计一次新增', async () => {
  const h = new SearchHandler()
  const search = vi.fn(async () => [
    { title: 'battery thermal', url: 'https://patents.google.com/patent/US1' },
  ])
  const out = await h.execute({
    state: {
      query: 'battery thermal',
      keywords: ['battery thermal cooling'],
      search_max_rounds: '2',
      coverage_threshold: '4',
    },
    provider: { search },
  })
  expect(out.prior_art).toHaveLength(1)
  expect(out.search_rounds).toMatchObject([
    { round: 1, newHits: 1 },
    { round: 2, newHits: 0 },
  ])
})

it('search：轮次之间取消时以类型化错误停止', async () => {
  const controller = new AbortController()
  const search = vi.fn(async () => {
    controller.abort()
    return [{ title: 'battery thermal', url: 'https://patents.google.com/patent/US1' }]
  })
  await expect(new SearchHandler().execute({
    state: {
      query: 'battery thermal',
      keywords: ['battery thermal cooling'],
      search_max_rounds: '3',
      coverage_threshold: '4',
    },
    provider: { search },
    signal: controller.signal,
  })).rejects.toMatchObject({ name: 'StageCancelledError', stageId: 'search' })
})

it('search：max_results_per_round 覆盖单轮条数上限', async () => {
  const h = new SearchHandler()
  const search = vi.fn(async () => [])
  await h.execute({
    state: { query: 'battery', max_results: '10', max_results_per_round: '2' },
    provider: { search },
  })
  expect(search).toHaveBeenCalledWith('battery', { maxResults: 2 })
})

it('keywords：LLM 失败与 JSON 解析失败降级', async () => {
  const h = new KeywordsHandler()
  const failing = await h.execute({
    state: { extraction_result: 'x' },
    provider: { callLLM: async () => { throw new Error('timeout') } },
  })
  expect(String(failing._error)).toMatch(/LLM 调用失败: timeout/)
  const throwing = await h.execute({
    state: { extraction_result: 'x' },
    provider: { callLLM: async () => { throw 'boom' } },
  })
  expect(String(throwing._error)).toMatch(/LLM 调用失败: boom/)
  const noKeywords = await h.execute({
    state: { extraction_result: 'x' },
    provider: { callLLM: async () => JSON.stringify({ other: [] }) },
  })
  expect(String(noKeywords._error)).toMatch(/keywords 不是数组/)
})

it('keywords：经 provider.llm 端口路由（schema/temperature 透传）', async () => {
  const h = new KeywordsHandler()
  const port: StageProvider = {
    llm: {
      stream: async function* () {
        yield { type: 'delta', text: '{"keywords": ["关键词1"]}' }
        yield { type: 'done' }
      },
    },
  }
  const out = await h.execute({ state: { extraction_result: 'x' }, provider: port })
  expect(out.keywords).toEqual(['关键词1'])
})

it('compare：prior_art 缺 title/snippet 的格式化', async () => {
  const h = new CompareHandler()
  const captured: { prompt?: string } = {}
  const out = await h.execute({
    state: { claim: '特征 F1', prior_art: [{ url: 'https://example.com/d1' }] },
    provider: {
      callLLM: async (prompt) => {
        captured.prompt = prompt
        return JSON.stringify({ claim_chart: [{ feature: 'F1', prior_art_match: '', identical: false }] })
      },
    },
  })
  expect(captured.prompt).toContain('[1] 未命名 (https://example.com/d1)')
  expect(captured.prompt).not.toContain('undefined')
  expect(out.claim_chart).toEqual([{ feature: 'F1', prior_art_match: '', identical: false }])
  expect(out.diff_features).toEqual([])
})

it('compare：缺 diff_features / 缺 claim_chart / 失败路径', async () => {
  const h = new CompareHandler()
  const noDiff = await h.execute({
    state: { claim: 'F1', prior_art: [] },
    provider: { callLLM: async () => JSON.stringify({ claim_chart: [{ feature: 'F1' }] }) },
  })
  expect(noDiff.diff_features).toEqual([])

  const noChart = await h.execute({
    state: { claim: 'F1' },
    provider: { callLLM: async () => '{"foo":1}' },
  })
  expect(String(noChart._error)).toMatch(/claim_chart 不是数组/)

  const noProvider = await h.execute({ state: { claim: 'F1' }, provider: {} })
  expect(String(noProvider._error)).toMatch(/未配置 LLM/)

  const noClaim = await h.execute({ state: {}, provider: { callLLM: async () => '{}' } })
  expect(String(noClaim._error)).toMatch(/权利要求为空/)

  const failing = await h.execute({ state: { claim: 'F1' }, provider: { callLLM: async () => { throw new Error('x') } } })
  expect(String(failing._error)).toMatch(/LLM 调用失败/)
})

it('novelty：无 LLM / 缺 assessments / 缺 conclusion', async () => {
  const h = new NoveltyHandler()
  const noProvider = await h.execute({ state: { features: ['F1'] }, provider: {} })
  expect(String(noProvider._error)).toMatch(/未配置 LLM/)

  const noAssessments = await h.execute({
    state: { features: ['F1'] },
    provider: { callLLM: async () => JSON.stringify({ conclusion: 'c' }) },
  })
  expect(String(noAssessments._error)).toMatch(/assessments 不是数组/)

  const noConclusion = await h.execute({
    state: { features: ['F1'] },
    provider: { callLLM: async () => JSON.stringify({ assessments: [{ feature: 'F1', disclosed: false }] }) },
  })
  expect(noConclusion.novelty_conclusion).toBe('')

  const failing = await h.execute({ state: { features: ['F1'] }, provider: { callLLM: async () => { throw new Error('x') } } })
  expect(String(failing._error)).toMatch(/LLM 调用失败/)
})

it('novelty：空、无关、遗漏和冲突的 assessments 降级，完整覆盖才成功', async () => {
  const h = new NoveltyHandler()
  const state = { features: ['A', 'B'], prior_art: [] }
  const run = (assessments: unknown[]) => h.execute({
    state,
    provider: { callLLM: async () => JSON.stringify({ assessments, conclusion: 'c' }) },
  })
  expect(String((await run([]))._error)).toMatch(/assessments 为空/)
  expect(String((await run([{ feature: '无关特征', disclosed: false }]))._error)).toMatch(/不是输入特征/)
  expect(String((await run([{ feature: 'A', disclosed: false }]))._error)).toMatch(/未覆盖输入特征：B/)
  expect(String((await run([
    { feature: 'A', disclosed: false },
    { feature: 'A', disclosed: true },
    { feature: 'B', disclosed: false },
  ]))._error)).toMatch(/互相冲突/)
  const ok = await run([
    { feature: 'A', disclosed: false },
    { feature: 'B', disclosed: true },
  ])
  expect(ok._error).toBeUndefined()
  expect(ok.novelty_conclusion).toBe('c')
})

it('novelty：features 出现非字符串或空白项时按项降级', async () => {
  const h = new NoveltyHandler()
  const nonString = await h.execute({
    state: { features: ['F1', 42] },
    provider: { callLLM: async () => '{}' },
  })
  expect(String(nonString._error)).toContain('features[1] 必须是非空字符串')

  const blank = await h.execute({
    state: { features: ['F1', '   '] },
    provider: { callLLM: async () => '{}' },
  })
  expect(String(blank._error)).toContain('features[1] 必须是非空字符串')

  // 直接给单个空白项：下标 0 也要拒绝，且不会发起 LLM 调用。
  let called = 0
  const onlyBlank = await h.execute({
    state: { features: ['\t'] },
    provider: { callLLM: async () => { called += 1; return '{}' } },
  })
  expect(String(onlyBlank._error)).toContain('features[0] 必须是非空字符串')
  expect(called).toBe(0)
})
