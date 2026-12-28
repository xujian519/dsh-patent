import { describe, expect, it, vi } from 'vitest'
import { createPatentSearchTool } from '../src/tool/patent-search.ts'
import { createPatentMetadataTool } from '../src/tool/patent-metadata.ts'
import { createPatentLegalStatusTool } from '../src/tool/patent-legal-status.ts'
import { CNIPR_CHANNEL, GOOGLE_PATENTS_CHANNEL } from '../src/tool/internal/upstream-channel.ts'
import { PatentToolError } from '../src/error.ts'

const signal = new AbortController().signal
const googleEmpty = { query: 'q', total: 0, hits: [], warnings: [] }
const cnpirHit = {
  patent: 'CN211350734U',
  title: '电池',
  assignee: '申请人',
  publicationDate: '2020-08-25',
  abstract: '摘要',
}
const activeRecord = {
  patent_number: 'CN2023113560975',
  title: 'T',
  status: 'Active',
  ifi_status: 'x',
  estimated_expiration: '2030',
  filing_date: '2010',
  grant_date: '2012',
  applicant: 'A',
  inventor: 'I',
  events_summary: [],
  url: 'u',
}
const cnpirLegalRecords = [{
  number: 'CN2023113560975',
  appNumber: '202311356097.5',
  total: 1,
  records: [{ app_number: '202311356097.5', announce_date: '2023.12.29', status: '实质审查的生效', status_info: '实质审查的生效' }],
}]
const metadataData = {
  title: 'T', application_number: '', inventor_name: '[]', assignee_name_orig: '[]', assignee_name_current: '[]',
  pub_date: '', filing_date: '', priority_date: '', grant_date: '', expiration_date: '', legal_status: '', ifi_status: '',
  estimated_expiration: '', pdf_url: '', classifications: '[]', forward_cite_no_family: '[]', forward_cite_yes_family: '[]',
  backward_cite_no_family: '[]', backward_cite_yes_family: '[]', abstract_text: 'A',
}

describe('upstream retry rejections and CNIPR cancellation', () => {
  it('retries transient search rejections and returns the late success', async () => {
    let calls = 0
    const tool = createPatentSearchTool({
      searchRetryDelaysMs: [0, 0],
      search: async () => {
        calls += 1
        if (calls < 3) throw new Error('fetch failed')
        return { query: 'q', total: 0, hits: [], warnings: [] }
      },
      cnipr: () => ({ search: async () => ({ total: 1, hits: [cnpirHit] }) }),
    })
    const result = await tool.execute({ query: 'q' }, { signal } as never)
    expect(calls).toBe(3)
    expect(result).toMatchObject({ channel: CNIPR_CHANNEL, total: 1 })
  })

  it('stops non-retryable search rejections after one attempt and preserves both channel outcomes', async () => {
    let calls = 0
    const tool = createPatentSearchTool({
      searchRetryDelaysMs: [0, 0],
      search: async () => {
        calls += 1
        throw new Error('bad request')
      },
      cnipr: () => ({ search: async () => { throw new Error('CNIPR down') } }),
    })
    const failure = await tool.execute({ query: 'q' }, { signal } as never).then(() => undefined, (error: unknown) => error)
    expect(calls).toBe(1)
    expect(failure).toMatchObject({
      code: 'tool_execution_failed',
      details: {
        attempts: 1,
        channelsConsulted: [
          { name: GOOGLE_PATENTS_CHANNEL, outcome: 'failed', reason: 'bad request' },
          { name: CNIPR_CHANNEL, outcome: 'failed', reason: 'CNIPR down' },
        ],
        tool: 'patent_search',
      },
    })
    expect((failure as { cause?: Error }).cause?.message).toBe('bad request')
    expect(String(failure)).toContain('CNIPR down')
  })

  it('returns tool_aborted when search is cancelled while CNIPR returns hits or fails', async () => {
    for (const mode of ['hit', 'throw', 'empty'] as const) {
      const controller = new AbortController()
      const tool = createPatentSearchTool({
        searchRetryDelaysMs: [],
        search: async () => googleEmpty,
        cnipr: () => ({
          search: async () => {
            controller.abort()
            if (mode === 'throw') throw new Error('aborted')
            return mode === 'hit' ? { total: 1, hits: [cnpirHit] } : { total: 0, hits: [] }
          },
        }),
      })
      await expect(tool.execute({ query: 'q' }, { signal: controller.signal } as never))
        .rejects.toMatchObject({ code: 'tool_aborted' })
    }
  })

  it('does not start CNIPR when the first channel aborts before fallback', async () => {
    const controller = new AbortController()
    const cniprSearch = vi.fn(async () => ({ total: 1, hits: [cnpirHit] }))
    const tool = createPatentSearchTool({
      search: async () => {
        controller.abort()
        return googleEmpty
      },
      cnipr: () => ({ search: cniprSearch }),
    })
    await expect(tool.execute({ query: 'q' }, { signal: controller.signal } as never))
      .rejects.toMatchObject({ code: 'tool_aborted' })
    expect(cniprSearch).not.toHaveBeenCalled()
  })

  it('retries transient metadata rejections and wraps exhausted rejections with CNIPR diagnostics', async () => {
    let recoveredCalls = 0
    const recovered = createPatentMetadataTool({
      scrapeRetryDelaysMs: [0, 0],
      scrape: async (patent) => {
        recoveredCalls += 1
        if (recoveredCalls < 3) throw new Error('fetch failed')
        return { success: true, patent, url: 'u', data: metadataData, errorCode: '' as const, errorMessage: '', parseWarnings: [] }
      },
    })
    await expect(recovered.execute({ patent: 'CN218483312U' }, { signal } as never))
      .resolves.toMatchObject({ success: true })

    let exhaustedCalls = 0
    const exhausted = createPatentMetadataTool({
      scrapeRetryDelaysMs: [0, 0],
      scrape: async () => {
        exhaustedCalls += 1
        throw new Error('fetch failed')
      },
      cnipr: () => ({ search: async () => { throw new Error('CNIPR down') } }),
    })
    const failure = await exhausted.execute({ patent: 'CN218483312U' }, { signal } as never)
      .then(() => undefined, (error: unknown) => error)
    expect(exhaustedCalls).toBe(3)
    expect(failure).toMatchObject({
      code: 'tool_execution_failed',
      details: {
        attempts: 3,
        tool: 'patent_metadata',
        patent: 'CN218483312U',
        channelsConsulted: [
          { name: GOOGLE_PATENTS_CHANNEL, outcome: 'failed', reason: 'fetch failed' },
          { name: CNIPR_CHANNEL, outcome: 'failed', reason: 'CNIPR down' },
        ],
      },
    })
    expect((failure as { cause?: Error }).cause?.message).toBe('fetch failed')
    expect(String(failure)).toContain('已退避重试 2 次仍未成功')
  })

  it('stops non-retryable metadata rejections after one attempt', async () => {
    let calls = 0
    const tool = createPatentMetadataTool({
      scrapeRetryDelaysMs: [0, 0],
      scrape: async () => {
        calls += 1
        throw new Error('invalid number')
      },
    })
    await expect(tool.execute({ patent: 'CN218483312U' }, { signal } as never))
      .rejects.toMatchObject({ code: 'tool_execution_failed', details: { attempts: 1 } })
    expect(calls).toBe(1)
  })

  it('returns tool_aborted when metadata is cancelled while CNIPR resolves hits', async () => {
    const controller = new AbortController()
    const tool = createPatentMetadataTool({
      scrapeRetryDelaysMs: [],
      scrape: async patent => ({ success: false, patent, url: 'u', data: null, errorCode: 'NOT_FOUND' as const, errorMessage: 'not found', parseWarnings: [] }),
      cnipr: () => ({
        search: async () => {
          controller.abort()
          return { total: 1, hits: [{ patent: 'CN218483312U', title: 'T', assignee: 'A', publicationDate: '2024-01-01', abstract: 'A' }] }
        },
      }),
    })
    await expect(tool.execute({ patent: 'CN218483312U' }, { signal: controller.signal } as never))
      .rejects.toMatchObject({ code: 'tool_aborted' })
  })

  it('preserves typed rejection codes and maps timeout-like rejections to tool_timeout', async () => {
    const typed = createPatentSearchTool({
      searchRetryDelaysMs: [],
      search: async () => { throw new PatentToolError('invalid_tool_input', 'bad engine input', { tool: 'patent_search' }) },
    })
    const typedFailure = await typed.execute({ query: 'q' }, { signal } as never)
      .then(() => undefined, (error: unknown) => error)
    expect(typedFailure).toMatchObject({
      code: 'invalid_tool_input',
      details: { attempts: 1, tool: 'patent_search' },
    })
    expect((typedFailure as { cause?: Error }).cause?.message).toBe('bad engine input')

    const timedOut = createPatentSearchTool({
      searchRetryDelaysMs: [],
      search: async () => { throw new Error('检索超时: upstream') },
    })
    const timeoutFailure = await timedOut.execute({ query: 'q' }, { signal } as never)
      .then(() => undefined, (error: unknown) => error)
    expect(timeoutFailure).toMatchObject({ code: 'tool_timeout' })
    expect((timeoutFailure as { cause?: Error }).cause?.message).toBe('检索超时: upstream')
  })

  it('does not retry typed rejections when retry delays are configured', async () => {
    let searchCalls = 0
    const typedSearch = createPatentSearchTool({
      searchRetryDelaysMs: [0],
      search: async () => {
        searchCalls += 1
        throw new PatentToolError('invalid_tool_input', 'bad engine input', { tool: 'patent_search' })
      },
    })
    await expect(typedSearch.execute({ query: 'q' }, { signal } as never)).rejects.toMatchObject({ code: 'invalid_tool_input' })
    expect(searchCalls).toBe(1)

    let scrapeCalls = 0
    const typedScrape = createPatentMetadataTool({
      scrapeRetryDelaysMs: [0],
      scrape: async () => {
        scrapeCalls += 1
        throw new PatentToolError('invalid_tool_input', 'bad scrape input', { tool: 'patent_metadata' })
      },
    })
    await expect(typedScrape.execute({ patent: 'CN218483312U' }, { signal } as never))
      .rejects.toMatchObject({ code: 'invalid_tool_input' })
    expect(scrapeCalls).toBe(1)
  })

  it('maps metadata thrown timeout rejections to tool_timeout', async () => {
    const tool = createPatentMetadataTool({
      scrapeRetryDelaysMs: [],
      scrape: async () => { throw new Error('timed out waiting for scrape') },
    })
    await expect(tool.execute({ patent: 'CN218483312U' }, { signal } as never)).rejects.toMatchObject({
      code: 'tool_timeout',
      details: { attempts: 1 },
    })
  })

  it('handles settled search failure variants with second-channel diagnostics', async () => {
    const timeoutTool = createPatentSearchTool({
      searchRetryDelaysMs: [],
      search: async () => ({ query: 'q', total: 0, hits: [], warnings: ['检索超时: slow'] }),
    })
    await expect(timeoutTool.execute({ query: 'q' }, { signal } as never)).rejects.toMatchObject({
      code: 'tool_timeout',
      details: { attempts: 1, tool: 'patent_search' },
    })

    const invalidTool = createPatentSearchTool({
      searchRetryDelaysMs: [],
      search: async () => ({ query: 'q', total: 0, hits: [], warnings: ['查询条件为空'] }),
      cnipr: () => ({ search: async () => { throw new Error('CNIPR down') } }),
    })
    const invalid = await invalidTool.execute({ query: 'q' }, { signal } as never)
      .then(() => undefined, (error: unknown) => error)
    expect(invalid).toMatchObject({ code: 'invalid_tool_input' })
    expect(String(invalid)).toContain('CNIPR down')

    const genericTool = createPatentSearchTool({
      searchRetryDelaysMs: [],
      search: async () => ({ query: 'q', total: 0, hits: [], warnings: ['检索失败: boom'] }),
    })
    await expect(genericTool.execute({ query: 'q' }, { signal } as never)).rejects.toMatchObject({
      code: 'tool_execution_failed',
    })
  })

  it('maps metadata TIMEOUT results and typed scrape rejections with attempts and channels', async () => {
    const timeoutTool = createPatentMetadataTool({
      scrapeRetryDelaysMs: [],
      scrape: async patent => ({
        success: false, patent, url: 'u', data: null, errorCode: 'TIMEOUT' as const,
        errorMessage: 'timed out', parseWarnings: [],
      }),
      cnipr: () => ({ search: async () => { throw new Error('CNIPR down') } }),
    })
    await expect(timeoutTool.execute({ patent: 'CN218483312U' }, { signal } as never)).rejects.toMatchObject({
      code: 'tool_timeout',
      details: { attempts: 1, tool: 'patent_metadata', patent: 'CN218483312U' },
    })

    const typedTool = createPatentMetadataTool({
      scrapeRetryDelaysMs: [],
      scrape: async () => { throw new PatentToolError('invalid_tool_input', 'bad scrape input', { tool: 'patent_metadata' }) },
    })
    const typedFailure = await typedTool.execute({ patent: 'CN218483312U' }, { signal } as never)
      .then(() => undefined, (error: unknown) => error)
    expect(typedFailure).toMatchObject({ code: 'invalid_tool_input', details: { attempts: 1 } })
    expect((typedFailure as { cause?: Error }).cause?.message).toBe('bad scrape input')
  })

  it('returns tool_aborted when legal status is cancelled while CNIPR returns legal records', async () => {
    for (const mode of ['records', 'empty', 'throw'] as const) {
      const controller = new AbortController()
      const tool = createPatentLegalStatusTool({
        checker: { checkBatch: async () => ({ CN2023113560975: { ...activeRecord, status: 'UNKNOWN', error: 'HTTP 503' } }) },
        cnipr: () => ({
          legalStatus: async () => {
            controller.abort()
            if (mode === 'throw') throw new Error('aborted')
            return mode === 'records' ? cnpirLegalRecords : []
          },
        }),
      })
      await expect(tool.execute({ patents: ['CN2023113560975'] }, { signal: controller.signal } as never))
        .rejects.toMatchObject({ code: 'tool_aborted' })
    }
  })
})
