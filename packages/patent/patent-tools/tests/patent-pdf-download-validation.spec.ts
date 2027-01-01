import { afterEach, describe, expect, it, vi } from 'vitest'
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPatentPdfDownloadTool } from '../src/tool/patent-pdf-download.ts'
import { GOOGLE_PATENTS_CHANNEL } from '../src/tool/internal/upstream-channel.ts'

const signal = new AbortController().signal
const PDF = '%PDF-1.4 ' + 'x'.repeat(600)
const roots: string[] = []

afterEach(async () => {
  vi.useRealTimers()
  for (const root of roots.splice(0)) {
    try { await chmod(root, 0o700) } catch (_error) { /* path may be absent */ }
    await rm(root, { recursive: true, force: true })
  }
})

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-pdf-validate-'))
  roots.push(dir)
  return dir
}

function ok(patent: string, path: string): { patent: string; status: 'ok'; path: string; channel: string } {
  return { patent, status: 'ok', path, channel: GOOGLE_PATENTS_CHANNEL }
}

describe('patent_pdf_download runner result validation', () => {
  it('rejects missing, empty, HTML, directory, symlink, and out-of-directory ok files', async () => {
    const dir = await tempDir()
    const outside = await tempDir()
    await writeFile(join(outside, 'outside.pdf'), PDF)
    await writeFile(join(dir, 'EMPTY.pdf'), '')
    await writeFile(join(dir, 'HTML.pdf'), '<html>' + 'x'.repeat(600))
    await mkdir(join(dir, 'FOLDER.pdf'))
    await symlink(join(outside, 'outside.pdf'), join(dir, 'LINK.pdf'))
    await writeFile(join(dir, 'OTHER.pdf'), PDF)
    let fetchCalls = 0
    const tool = createPatentPdfDownloadTool({
      runEgo: async () => ({
        items: [
          ok('MISSING', join(dir, 'MISSING.pdf')),
          ok('EMPTY', join(dir, 'EMPTY.pdf')),
          ok('HTML', join(dir, 'HTML.pdf')),
          ok('FOLDER', join(dir, 'FOLDER.pdf')),
          ok('LINK', join(dir, 'LINK.pdf')),
          ok('OTHER', join(dir, 'OTHER2.pdf')),
        ],
      }),
      resolveOutputDir: () => dir,
      fetchImpl: async () => {
        fetchCalls += 1
        return new Response(PDF, { status: 200, headers: { 'content-type': 'application/pdf' } })
      },
    })
    const output = await tool.execute({ patents: ['MISSING', 'EMPTY', 'HTML', 'FOLDER', 'LINK', 'OTHER'] }, { signal } as never) as {
      results: Array<{ patent: string; status: string; error?: string }>
      summary: { total: number; ok: number; failed: number }
    }
    expect(fetchCalls).toBe(0)
    expect(output.summary).toEqual({ total: 6, ok: 0, failed: 6 })
    expect(output.results.map(item => item.patent)).toEqual(['MISSING', 'EMPTY', 'HTML', 'FOLDER', 'LINK', 'OTHER'])
    for (const item of output.results) {
      expect(item.status).toBe('failed')
      expect(item.error).toContain('文件校验失败')
    }
    expect(output.results[0]?.error).toContain('无法读取下载文件')
    expect(output.results[1]?.error).toContain('文件过小')
    expect(output.results[2]?.error).toContain('文件不是 PDF')
    expect(output.results[3]?.error).toContain('不是普通文件')
    expect(output.results[4]?.error).toContain('不是普通文件')
    expect(output.results[5]?.error).toContain('文件路径不是输出目录约定')
  })

  it('keeps optional runner diagnostics on validated ok items and validation failures', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'WITHURL.pdf'), PDF)
    const tool = createPatentPdfDownloadTool({
      runEgo: async () => ({
        items: [
          { ...ok('WITHURL', join(dir, 'WITHURL.pdf')), pdfUrl: 'https://cdn/WITHURL.pdf' },
          { ...ok('WITHOUT', join(dir, 'WITHOUT.pdf')), error: 'runner note' },
        ],
      }),
      resolveOutputDir: () => dir,
    })
    const output = await tool.execute({ patents: ['WITHURL', 'WITHOUT'] }, { signal } as never) as {
      results: Array<{ patent: string; status: string; pdfUrl?: string; error?: string }>
      summary: { total: number; ok: number; failed: number }
    }
    expect(output.summary).toEqual({ total: 2, ok: 1, failed: 1 })
    expect(output.results[0]).toMatchObject({ status: 'ok', pdfUrl: 'https://cdn/WITHURL.pdf' })
    expect(output.results[1]?.error).toContain('runner note')
    expect(output.results[1]?.error).toContain('文件校验失败')
  })

  it('renders an ok item without a path through the shared renderer', () => {
    const tool = createPatentPdfDownloadTool({
      runEgo: async () => ({ items: [] }),
      resolveOutputDir: () => '/tmp',
    })
    const rendered = tool.output.render?.(
      { patents: ['US1A'] },
      {
        results: [{ patent: 'US1A', status: 'ok', channel: '' }],
        summary: { total: 1, ok: 1, failed: 0 },
        outputDir: '/tmp',
        warnings: [],
      },
    )
    expect(JSON.stringify(rendered)).toContain('- US1A: ok')
  })

  it('F-PAT-752：renders per-item retrieval times and exact retry diagnostics on single lines', () => {
    const tool = createPatentPdfDownloadTool({
      runEgo: async () => ({ items: [] }),
      resolveOutputDir: () => '/tmp',
    })
    const rendered = tool.output.render?.(
      { patents: ['US1A', 'US2A', 'US3A', 'US4A', 'US5A', 'US6A'] },
      {
        results: [
          {
            patent: 'US1A', status: 'ok', path: '/out/US1A.pdf', channel: GOOGLE_PATENTS_CHANNEL,
            method: 'browser', retrievedAt: '2026-01-01T00:00:00.000Z',
          },
          {
            patent: 'US2A', status: 'ok', path: '/out/US2A.pdf', channel: '',
            method: 'skip', retrievedAt: '2025-12-31T23:59:59.000Z',
          },
          {
            patent: 'US3A', status: 'ok', path: '/out/US3A.pdf', channel: GOOGLE_PATENTS_CHANNEL,
            method: 'http',
          },
          {
            patent: 'US4A', status: 'failed', error: '限流', channel: GOOGLE_PATENTS_CHANNEL,
            pdfUrl: 'https://cdn/US4A.pdf', networkErrorCode: 'network_rate_limited', retryAfterMs: 5000,
          },
          {
            patent: 'US5A', status: 'failed', error: '超时', channel: '', networkErrorCode: 'network_timeout',
          },
          {
            patent: 'US6A', status: 'failed', error: '普通失败', channel: '', retryAfterMs: 0,
          },
        ],
        summary: { total: 6, ok: 3, failed: 3 },
        outputDir: '/out\n主目录',
        recorded: '证据\n文件',
        warnings: ['告警\n第二行'],
      },
    )
    const out = (rendered ?? []).map(block => block.type === 'text' ? block.text : '').join('')
    const lines = out.split('\n')
    const lineFor = (patent: string): string => lines.find(line => line.startsWith(`- ${patent}:`)) ?? ''
    expect(out).toContain('输出目录：/out\\n主目录')
    expect(out).toContain('截图留证：证据\\n文件')
    expect(out).toContain('- 告警\\n第二行')
    expect(out).not.toContain('\n主目录')
    expect(out).not.toContain('\n第二行')
    expect(lineFor('US1A')).toContain('取数：2026-01-01T00:00:00.000Z')
    expect(lineFor('US2A')).toContain('取数：2025-12-31T23:59:59.000Z')
    expect(lineFor('US2A')).not.toContain('2026-01-01')
    expect(lineFor('US3A')).not.toContain('取数：')
    expect(lineFor('US4A')).toContain('限流')
    expect(lineFor('US4A')).toContain('网络错误：network_rate_limited')
    expect(lineFor('US4A')).toContain('建议等待：5000ms')
    expect(lineFor('US5A')).toContain('网络错误：network_timeout')
    expect(lineFor('US5A')).not.toContain('建议等待')
    expect(lineFor('US6A')).toContain('建议等待：0ms')
    expect(lineFor('US6A')).not.toContain('网络错误')
    expect(lineFor('US4A')).toContain('通道：Google Patents（nuo 引擎）')
  })

  it('normalizes duplicate and missing rows into per-patent failures and keeps summary invariant', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'US2A.pdf'), PDF)
    const tool = createPatentPdfDownloadTool({
      runEgo: async () => ({
        items: [ok('US2A', join(dir, 'US2A.pdf')), ok('US2A', join(dir, 'US2A.pdf'))],
      }),
      resolveOutputDir: () => dir,
    })
    const output = await tool.execute({ patents: ['US1A', 'US2A'] }, { signal } as never) as {
      results: Array<{ patent: string; status: string; error?: string }>
      summary: { total: number; ok: number; failed: number }
    }
    expect(output.results.map(item => item.patent)).toEqual(['US1A', 'US2A'])
    expect(output.results.map(item => item.status)).toEqual(['failed', 'failed'])
    expect(output.results[0]?.error).toContain('runner 未返回该篇结果')
    expect(output.results[1]?.error).toContain('runner 返回重复结果（2 条）')
    expect(output.summary).toEqual({ total: 2, ok: 0, failed: 2 })
    expect(output.summary.ok + output.summary.failed).toBe(output.summary.total)
  })

  it('rejects a runner result for an unknown patent', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'US1A.pdf'), PDF)
    const tool = createPatentPdfDownloadTool({
      runEgo: async () => ({ items: [ok('US1A', join(dir, 'US1A.pdf')), ok('US9A', join(dir, 'US9A.pdf'))] }),
      resolveOutputDir: () => dir,
    })
    await expect(tool.execute({ patents: ['US1A'] }, { signal } as never))
      .rejects.toMatchObject({ code: 'tool_execution_failed', details: { patent: 'US9A' } })
  })

  it('reorders a valid batch to request order and reports manifest write warnings instead of swallowing them', async () => {
    const dir = await tempDir()
    await writeFile(join(dir, 'US1A.pdf'), PDF)
    await writeFile(join(dir, 'US2A.pdf'), PDF)
    await chmod(dir, 0o500)
    const tool = createPatentPdfDownloadTool({
      runEgo: async () => ({ items: [ok('US2A', join(dir, 'US2A.pdf')), ok('US1A', join(dir, 'US1A.pdf'))] }),
      resolveOutputDir: () => dir,
    })
    const output = await tool.execute({ patents: ['US1A', 'US2A'] }, { signal } as never) as {
      results: Array<{ patent: string; status: string }>
      summary: { total: number; ok: number; failed: number }
      warnings: string[]
    }
    await chmod(dir, 0o700)
    expect(output.results.map(item => item.patent)).toEqual(['US1A', 'US2A'])
    expect(output.summary).toEqual({ total: 2, ok: 2, failed: 0 })
    expect(output.warnings.filter(line => line.includes('续传记录写入失败'))).toHaveLength(2)
  })
})

describe('patent_pdf_download fallback budget', () => {
  it.each([999, 1000, 1001])('finishes a hanging fetch within the declared %ims budget', async (budget) => {
    vi.useFakeTimers()
    const dir = await tempDir()
    let started: () => void = () => {}
    const fetchStarted = new Promise<void>((resolve) => { started = resolve })
    const hanging: typeof fetch = (_url, init) => {
      started()
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => { reject(new Error('attempt deadline')) }, { once: true })
      })
    }
    const tool = createPatentPdfDownloadTool({
      runEgo: async () => ({ items: [{ channel: GOOGLE_PATENTS_CHANNEL, patent: 'US1A', status: 'fallback', pdfUrl: 'https://cdn/US1A.pdf' }] }),
      resolveOutputDir: () => dir,
      fetchImpl: hanging,
      fetchFallbackRetry: { maxRetries: 0 },
    })
    const start = Date.now()
    let completedAt = 0
    const pending = tool.execute({ patents: ['US1A'], timeoutMs: budget }, { signal } as never)
      .then((value) => { completedAt = Date.now(); return value })
    await fetchStarted
    await vi.advanceTimersByTimeAsync(budget)
    const output = await pending as { results: Array<{ status: string; networkErrorCode?: string; error?: string }> }
    expect(completedAt - start).toBeLessThanOrEqual(budget + 1)
    expect(output.results[0]?.status).toBe('failed')
    expect(output.results[0]?.networkErrorCode).toBe('network_timeout')
    expect(output.results[0]?.error).toContain(`单腿预算 ${String(budget)}ms`)
    expect(output.results[0]?.error).toContain(`实际分配 ${String(budget)}ms/次`)
  })

  it('divides a multi-attempt hanging fetch across the total budget', async () => {
    vi.useFakeTimers()
    const dir = await tempDir()
    let calls = 0
    let started: () => void = () => {}
    const fetchStarted = new Promise<void>((resolve) => { started = resolve })
    const hanging: typeof fetch = (_url, init) => {
      calls += 1
      started()
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => { reject(new Error('attempt deadline')) }, { once: true })
      })
    }
    const tool = createPatentPdfDownloadTool({
      runEgo: async () => ({ items: [{ channel: GOOGLE_PATENTS_CHANNEL, patent: 'US1A', status: 'fallback', pdfUrl: 'https://cdn/US1A.pdf' }] }),
      resolveOutputDir: () => dir,
      fetchImpl: hanging,
      fetchFallbackRetry: { maxRetries: 2, baseDelayMs: 0, maxDelayMs: 0 },
    })
    const start = Date.now()
    let completedAt = 0
    const pending = tool.execute({ patents: ['US1A'], timeoutMs: 300 }, { signal } as never)
      .then((value) => { completedAt = Date.now(); return value })
    await fetchStarted
    await vi.advanceTimersByTimeAsync(300)
    const output = await pending as { results: Array<{ status: string; networkErrorCode?: string; error?: string }> }
    expect(calls).toBe(3)
    expect(completedAt - start).toBeLessThanOrEqual(301)
    expect(output.results[0]?.status).toBe('failed')
    expect(output.results[0]?.networkErrorCode).toBe('network_timeout')
    expect(output.results[0]?.error).toMatch(/实际分配 \d+ms\/次/)
  })
})
