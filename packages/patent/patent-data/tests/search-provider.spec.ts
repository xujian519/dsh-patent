// nuo search provider factory: source-hit mapping to the { title, snippet, url }
// stage vocabulary, with the patent number as the title fallback and a five-hit
// default cap.
import { describe, expect, it, vi } from 'vitest'
import { createNuoSearchProvider } from '@deepseek-ai/dsh-patent-data'
import type { PatentSearchResult } from '@deepseek-ai/nuo-patent'

const searchPatentsMock = vi.hoisted(() => vi.fn<(query: string, options?: unknown) => Promise<PatentSearchResult>>())

vi.mock('@deepseek-ai/nuo-patent', () => ({ searchPatents: searchPatentsMock }))

describe('createNuoSearchProvider', () => {
  it('maps source hits to the stage vocabulary, falling back to the patent number', async () => {
    const search = vi.fn(async (): Promise<PatentSearchResult> => ({
      query: 'thermal',
      total: 2,
      hits: [
        {
          patent: 'US11452699B2',
          title: 'Thermal management system',
          assignee: 'Apple Inc.',
          publication_date: '2022-09-27',
          priority_date: '2019-12-31',
          abstract: 'A thermal management system.',
          url: 'https://patents.google.com/patent/US11452699B2',
        },
        {
          patent: 'CN115690481A',
          title: '',
          assignee: '',
          publication_date: '',
          priority_date: '',
          abstract: 'A cooling structure.',
          url: 'https://patents.google.com/patent/CN115690481A',
        },
      ],
      warnings: [],
    }))
    const provider = createNuoSearchProvider({ search })

    const hits = await provider.search!('thermal', { maxResults: 3 })

    expect(search).toHaveBeenCalledWith('thermal', { limit: 3 })
    expect(hits).toEqual([
      {
        title: 'Thermal management system',
        snippet: 'A thermal management system.',
        url: 'https://patents.google.com/patent/US11452699B2',
        publicationDate: '2022-09-27',
        assignee: 'Apple Inc.',
      },
      {
        title: 'CN115690481A',
        snippet: 'A cooling structure.',
        url: 'https://patents.google.com/patent/CN115690481A',
      },
    ])
  })

  it('defaults the hit cap to five', async () => {
    const search = vi.fn(async (): Promise<PatentSearchResult> => ({
      query: 'thermal',
      total: 0,
      hits: [],
      warnings: [],
    }))
    const provider = createNuoSearchProvider({ search })

    expect(await provider.search!('thermal')).toEqual([])
    expect(search).toHaveBeenCalledWith('thermal', { limit: 5 })
  })

  it('propagates errors from the underlying search (F-PAT-038)', async () => {
    const search = vi.fn(async (): Promise<PatentSearchResult> => {
      throw new Error('nuo connection lost')
    })
    const provider = createNuoSearchProvider({ search })
    await expect(provider.search!('thermal')).rejects.toThrow('nuo connection lost')
  })

  it('propagates timeouts from the underlying search (F-PAT-038)', async () => {
    const search = vi.fn(async (): Promise<PatentSearchResult> => {
      throw new Error('timeout')
    })
    const provider = createNuoSearchProvider({ search })
    await expect(provider.search!('thermal')).rejects.toThrow('timeout')
  })

  it('shares the default LRU cache across provider instances', async () => {
    searchPatentsMock.mockResolvedValue({
      query: 'shared cache query',
      total: 1,
      hits: [
        {
          patent: 'CN115690481A',
          title: 'Shared cache hit',
          assignee: '',
          publication_date: '',
          priority_date: '',
          abstract: 'A cooling structure.',
          url: 'https://patents.google.com/patent/CN115690481A',
        },
      ],
      warnings: [],
    })

    const first = createNuoSearchProvider()
    const second = createNuoSearchProvider()
    const firstHits = await first.search!('shared cache query', { maxResults: 2 })
    const secondHits = await second.search!('shared cache query', { maxResults: 2 })

    expect(searchPatentsMock).toHaveBeenCalledTimes(1)
    expect(secondHits).toEqual(firstHits)
    expect(firstHits).toEqual([
      {
        title: 'Shared cache hit',
        snippet: 'A cooling structure.',
        url: 'https://patents.google.com/patent/CN115690481A',
      },
    ])
  })
})
