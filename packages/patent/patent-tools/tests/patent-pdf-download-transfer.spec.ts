import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { downloadPdfFromUrl, runFallback } from '../src/tool/patent-pdf-download-transfer.ts'
import { GOOGLE_PATENTS_CHANNEL, PATSNAP_CHANNEL } from '../src/tool/internal/upstream-channel.ts'
import type { FallbackRequest, PatentDownloadItem, PatentPdfDownloadDeps } from '../src/tool/patent-pdf-download.ts'
import type { FallbackLink } from '../src/tool/patent-pdf-download.ts'

/** A failed first-pass item. */
function failed(patent: string, error?: string): PatentDownloadItem {
  return {
    patent,
    status: 'failed',
    channel: GOOGLE_PATENTS_CHANNEL,
    ...(error === undefined ? {} : { error }),
  }
}

/** Minimal dependencies: only `resolveFallback` participates. */
function deps(
  resolveFallback?: (requests: readonly FallbackRequest[], options: { timeoutMs: number }) => Promise<readonly FallbackLink[]>,
): PatentPdfDownloadDeps {
  return {
    runEgo: async () => ({ items: [] }),
    ...(resolveFallback === undefined ? {} : { resolveFallback }),
  }
}

const PDF = new TextEncoder().encode('%PDF-1.4 ' + 'x'.repeat(600))

/** A fetch implementation that serves a valid PDF for `ok` and 404 otherwise. */
function fetchFor(ok: boolean): typeof fetch {
  return async () => ok
    ? new Response(PDF, { status: 200, headers: { 'content-type': 'application/pdf' } })
    : new Response('gone', { status: 404, statusText: 'Not Found' })
}

/** 响应头已返回、body 永不结束的 fetch：覆盖 body 读取期限与取消。 */
function stalledBodyFetch(): typeof fetch {
  return async () => new Response(
    new ReadableStream<Uint8Array>({
      start() {},
      cancel() {
        throw new Error('cancel-fail')
      },
    }),
    { status: 200, headers: { 'content-type': 'application/pdf' } },
  )
}

describe('runFallback', () => {
  it('does nothing without a fallback or without failures', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-fallback-'))
    try {
      await expect(runFallback([failed('US1A')], deps(), dir, { timeoutMs: 1 })).resolves.toEqual({ items: [], warnings: [] })
      await expect(runFallback([], deps(async () => []), dir, { timeoutMs: 1 })).resolves.toEqual({ items: [], warnings: [] })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reports every request the resolver did not answer, with and without a reason', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-fallback-'))
    try {
      const result = await runFallback([failed('US1A'), failed('US2A', 'HTTP 403')], deps(async () => []), dir, { timeoutMs: 5_000 })
      expect(result.items[0]?.error).toBe('未取到 PDF；兜底通道未返回该号')
      expect(result.items[1]?.error).toBe('HTTP 403；兜底通道未返回该号')
      expect(result.warnings).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('names the record-level failure with and without the channel reason', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-fallback-'))
    try {
      const result = await runFallback([failed('US1A'), failed('US2A')], deps(async () => [
        { patent: 'US1A', channel: PATSNAP_CHANNEL, error: '记录没有 PDF' },
        { patent: 'US2A', channel: PATSNAP_CHANNEL },
      ]), dir, { timeoutMs: 5_000 })
      expect(result.items[0]?.error).toBe('未取到 PDF；记录没有 PDF')
      expect(result.items[1]?.error).toBe('未取到 PDF；兜底通道未给出 PDF')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('stringifies a non-Error resolver failure', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-fallback-'))
    try {
      const result = await runFallback([failed('US1A')], deps(async () => { throw 'offline' }), dir, { timeoutMs: 5_000 })
      expect(result.warnings[0]).toContain('offline')
      expect(result.items).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('renders a non-Error resolver object through its message', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-fallback-'))
    try {
      const result = await runFallback([failed('US1A')], deps(async () => { throw { message: 'offline' } }), dir, { timeoutMs: 5_000 })
      expect(result.warnings[0]).toContain('offline')
      expect(result.warnings[0]).not.toContain('[object Object]')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('downloads served links and keeps a distinct resolved number', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-fallback-'))
    try {
      const result = await runFallback([failed('US1A'), failed('US2A')], deps(async () => [
        { patent: 'US1A', channel: PATSNAP_CHANNEL, pdfUrl: 'https://data-pdf.example/US1A.pdf', resolvedNumber: 'US1B' },
        { patent: 'US2A', channel: PATSNAP_CHANNEL, pdfUrl: 'https://data-pdf.example/US2A.pdf' },
      ]), dir, { timeoutMs: 5_000, fetchImpl: fetchFor(true) })
      expect(result.items[0]?.status).toBe('ok')
      expect(result.items[0]?.resolvedNumber).toBe('US1B')
      expect(result.items[1]?.resolvedNumber).toBeUndefined()
      expect(result.warnings[0]).toContain('改由 PatSnap（智慧芽） 提供')
      expect(result.warnings[0]).toContain('无 PDF')
      expect(await readFile(join(dir, 'US1A.pdf'))).toBeTruthy()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps the original reason when the fallback download fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-fallback-'))
    try {
      const result = await runFallback([failed('US1A', 'HTTP 403')], deps(async () => [
        { patent: 'US1A', channel: PATSNAP_CHANNEL, pdfUrl: 'https://data-pdf.example/US1A.pdf' },
      ]), dir, { timeoutMs: 5_000, fetchImpl: fetchFor(false), fetchRetry: { maxRetries: 0 } })
      expect(result.items[0]?.status).toBe('failed')
      expect(result.items[0]?.error).toContain('HTTP 403')
      expect(result.items[0]?.error).toContain('PatSnap（智慧芽）下载失败')
      expect(result.warnings).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('lists fallback warnings in request order however the downloads finish', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-fallback-'))
    try {
      const delayed: typeof fetch = async (input) => {
        const url = input instanceof Request ? input.url : input instanceof URL ? input.href : input
        await new Promise(resolve => setTimeout(resolve, url.endsWith('US1A.pdf') ? 30 : 0))
        return new Response(PDF, { status: 200, headers: { 'content-type': 'application/pdf' } })
      }
      const result = await runFallback([failed('US1A'), failed('US2A')], deps(async () => [
        { patent: 'US1A', channel: PATSNAP_CHANNEL, pdfUrl: 'https://data-pdf.example/US1A.pdf' },
        { patent: 'US2A', channel: PATSNAP_CHANNEL, pdfUrl: 'https://data-pdf.example/US2A.pdf' },
      ]), dir, { timeoutMs: 5_000, fetchImpl: delayed, fetchRetry: { maxRetries: 0 } })
      expect(result.items.map(item => item.patent)).toEqual(['US1A', 'US2A'])
      expect(result.warnings).toHaveLength(2)
      expect(result.warnings[0]).toContain('US1A')
      expect(result.warnings[1]).toContain('US2A')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('bounds the body read after the response headers arrive', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-fallback-'))
    try {
      const result = await runFallback([failed('US1A')], deps(async () => [
        { patent: 'US1A', channel: PATSNAP_CHANNEL, pdfUrl: 'https://data-pdf.example/US1A.pdf' },
      ]), dir, { timeoutMs: 100, fetchImpl: stalledBodyFetch(), fetchRetry: { maxRetries: 0 } })
      expect(result.items[0]?.status).toBe('failed')
      expect(result.items[0]?.error).toContain('读取超时')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('stops before reading when the caller already aborted', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-fallback-'))
    try {
      const controller = new AbortController()
      controller.abort()
      const result = await runFallback([failed('US1A')], deps(async () => [
        { patent: 'US1A', channel: PATSNAP_CHANNEL, pdfUrl: 'https://data-pdf.example/US1A.pdf' },
      ]), dir, { timeoutMs: 5_000, signal: controller.signal, fetchImpl: stalledBodyFetch(), fetchRetry: { maxRetries: 0 } })
      expect(result.items[0]?.status).toBe('failed')
      expect(result.items[0]?.error).toContain('取消')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('stops the body read when the caller aborts', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-fallback-'))
    try {
      const controller = new AbortController()
      const pending = runFallback([failed('US1A')], deps(async () => [
        { patent: 'US1A', channel: PATSNAP_CHANNEL, pdfUrl: 'https://data-pdf.example/US1A.pdf' },
      ]), dir, { timeoutMs: 5_000, signal: controller.signal, fetchImpl: stalledBodyFetch(), fetchRetry: { maxRetries: 0 } })
      // 让 body 读取先开始，再取消：覆盖读取中的取消监听而不是启动前的中止检查。
      await new Promise(resolve => setTimeout(resolve, 20))
      controller.abort()
      const result = await pending
      expect(result.items[0]?.status).toBe('failed')
      expect(result.items[0]?.error).toContain('取消')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('treats a bodyless response as an invalid PDF', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-fallback-'))
    try {
      const emptyBody: typeof fetch = async () => new Response(null, {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      })
      const result = await runFallback([failed('US1A')], deps(async () => [
        { patent: 'US1A', channel: PATSNAP_CHANNEL, pdfUrl: 'https://data-pdf.example/US1A.pdf' },
      ]), dir, { timeoutMs: 1_000, fetchImpl: emptyBody, fetchRetry: { maxRetries: 0 } })
      expect(result.items[0]?.status).toBe('failed')
      expect(result.items[0]?.error).toContain('too small')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('shares one deadline between link resolution and fallback download', async () => {
    vi.useFakeTimers()
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-fallback-'))
    try {
      let started: () => void = () => {}
      const fetchStarted = new Promise<void>((resolve) => { started = resolve })
      const hanging: typeof fetch = (_input, init) => {
        started()
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => { reject(new Error('attempt deadline')) }, { once: true })
        })
      }
      const start = Date.now()
      let completedAt = 0
      const pending = runFallback([failed('US1A')], deps(async () => {
        await new Promise(resolve => setTimeout(resolve, 180))
        return [{ patent: 'US1A', channel: PATSNAP_CHANNEL, pdfUrl: 'https://data-pdf.example/US1A.pdf' }]
      }), dir, { timeoutMs: 300, fetchImpl: hanging, fetchRetry: { maxRetries: 0 } })
        .then((result) => { completedAt = Date.now(); return result })
      await vi.advanceTimersByTimeAsync(180)
      await fetchStarted
      await vi.advanceTimersByTimeAsync(120)
      const result = await pending
      expect(completedAt - start).toBeLessThanOrEqual(301)
      expect(result.items[0]?.status).toBe('failed')
      expect(result.items[0]?.error).toMatch(/timed out|读取超时/)
      expect(result.items[0]?.error).toContain('实际分配 120ms/次')
    } finally {
      vi.useRealTimers()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('does not start downloads when link resolution consumes the whole leg budget', async () => {
    vi.useFakeTimers()
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-fallback-'))
    try {
      const fetchImpl = vi.fn(async () => new Response(PDF, { status: 200, headers: { 'content-type': 'application/pdf' } }))
      const pending = runFallback([failed('US1A', 'HTTP 403')], deps(async () => {
        await new Promise(resolve => setTimeout(resolve, 350))
        return [{ patent: 'US1A', channel: PATSNAP_CHANNEL, pdfUrl: 'https://data-pdf.example/US1A.pdf' }]
      }), dir, { timeoutMs: 300, fetchImpl, fetchRetry: { maxRetries: 0 } })
      await vi.advanceTimersByTimeAsync(350)
      const result = await pending
      expect(fetchImpl).not.toHaveBeenCalled()
      expect(result.items[0]?.status).toBe('failed')
      expect(result.items[0]?.error).toContain('HTTP 403')
      expect(result.items[0]?.error).toContain('已耗尽 300ms 单腿预算')
      expect(result.warnings[0]).toContain('已耗尽 300ms 单腿预算')
    } finally {
      vi.useRealTimers()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('shares the fallback leg deadline across concurrent patent downloads', async () => {
    vi.useFakeTimers()
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-fallback-'))
    try {
      let calls = 0
      const hanging: typeof fetch = (_input, init) => {
        calls += 1
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => { reject(new Error('attempt deadline')) }, { once: true })
        })
      }
      const start = Date.now()
      let completedAt = 0
      const pending = runFallback([failed('US1A'), failed('US2A')], deps(async () => [
        { patent: 'US1A', channel: PATSNAP_CHANNEL, pdfUrl: 'https://data-pdf.example/US1A.pdf' },
        { patent: 'US2A', channel: PATSNAP_CHANNEL, pdfUrl: 'https://data-pdf.example/US2A.pdf' },
      ]), dir, { timeoutMs: 200, fetchImpl: hanging, fetchRetry: { maxRetries: 0 } })
        .then((result) => { completedAt = Date.now(); return result })
      await vi.advanceTimersByTimeAsync(200)
      const result = await pending
      expect(calls).toBe(2)
      expect(completedAt - start).toBeLessThanOrEqual(201)
      expect(result.items.map(item => item.status)).toEqual(['failed', 'failed'])
    } finally {
      vi.useRealTimers()
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('divides the fallback leg budget across retry attempts', async () => {
    vi.useFakeTimers()
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-fallback-'))
    try {
      const hanging: typeof fetch = (_input, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => { reject(new Error('aborted at attempt deadline')) }, { once: true })
      })
      const start = Date.now()
      let completedAt = 0
      const pending = runFallback([failed('US1A')], deps(async () => [
        { patent: 'US1A', channel: PATSNAP_CHANNEL, pdfUrl: 'https://data-pdf.example/US1A.pdf' },
      ]), dir, { timeoutMs: 300, fetchImpl: hanging, fetchRetry: { maxRetries: 2, baseDelayMs: 0 } })
        .then((result) => { completedAt = Date.now(); return result })
      await vi.advanceTimersByTimeAsync(1_000)
      const result = await pending
      expect(result.items[0]?.status).toBe('failed')
      // 三次尝试各 100ms（另有毫秒级退避）；不按尝试均分时同一 300ms 预算会耗到 900ms。
      expect(completedAt - start).toBeLessThan(600)
    } finally {
      vi.useRealTimers()
      await rm(dir, { recursive: true, force: true })
    }
  })
})


describe('downloadPdfFromUrl deadline and retry branches', () => {
  it('retries retryable status responses and custom retry statuses', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-transfer-'))
    try {
      let calls = 0
      const fetchImpl: typeof fetch = async () => {
        calls += 1
        if (calls === 1) return new Response('busy', { status: 503, statusText: 'Unavailable' })
        return new Response(PDF, { status: 200, headers: { 'content-type': 'application/pdf' } })
      }
      const ok = await downloadPdfFromUrl('https://cdn.example/a.pdf', join(dir, 'a.pdf'), {
        timeoutMs: 1_000,
        fetchImpl,
        fetchRetry: { maxRetries: 1, baseDelayMs: 0, maxDelayMs: 0 },
      })
      expect(ok).toMatchObject({ ok: true })
      expect(calls).toBe(2)

      calls = 0
      const custom: typeof fetch = async () => {
        calls += 1
        if (calls === 1) return new Response('teapot', { status: 418, statusText: "I'm a teapot" })
        return new Response(PDF, { status: 200, headers: { 'content-type': 'application/pdf' } })
      }
      const customOk = await downloadPdfFromUrl('https://cdn.example/b.pdf', join(dir, 'b.pdf'), {
        timeoutMs: 1_000,
        fetchImpl: custom,
        fetchRetry: { maxRetries: 1, baseDelayMs: 0, maxDelayMs: 0, retryStatuses: [418] },
      })
      expect(customOk).toMatchObject({ ok: true })
      expect(calls).toBe(2)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('retries 429 responses honoring Retry-After and stops when caller aborts during backoff', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-transfer-'))
    try {
      let calls = 0
      const fetchImpl: typeof fetch = async () => {
        calls += 1
        if (calls === 1) return new Response('', { status: 429, headers: { 'retry-after': '0' } })
        return new Response(PDF, { status: 200, headers: { 'content-type': 'application/pdf' } })
      }
      const ok = await downloadPdfFromUrl('https://cdn.example/a.pdf', join(dir, 'a.pdf'), {
        timeoutMs: 1_000,
        fetchImpl,
        fetchRetry: { maxRetries: 1, baseDelayMs: 0, maxDelayMs: 0 },
      })
      expect(ok).toMatchObject({ ok: true })
      expect(calls).toBe(2)

      const controller = new AbortController()
      const busy: typeof fetch = async () => new Response('busy', { status: 503, statusText: 'Unavailable' })
      const pending = downloadPdfFromUrl('https://cdn.example/c.pdf', join(dir, 'c.pdf'), {
        timeoutMs: 5_000,
        signal: controller.signal,
        fetchImpl: busy,
        fetchRetry: { maxRetries: 1, baseDelayMs: 1_000, maxDelayMs: 1_000 },
      })
      await new Promise(resolve => setTimeout(resolve, 20))
      controller.abort()
      const aborted = await pending
      expect(aborted).toMatchObject({ ok: false, networkErrorCode: 'network_abort' })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reports cancellation when aborted between headers and body read, and times out retries that finish past deadline', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-transfer-'))
    try {
      const controller = new AbortController()
      const abortOnFetch: typeof fetch = async () => {
        controller.abort()
        return new Response(PDF, { status: 200, headers: { 'content-type': 'application/pdf' } })
      }
      const aborted = await downloadPdfFromUrl('https://cdn.example/abort.pdf', join(dir, 'abort.pdf'), {
        timeoutMs: 1_000,
        signal: controller.signal,
        fetchImpl: abortOnFetch,
        fetchRetry: { maxRetries: 0 },
      })
      expect(aborted).toMatchObject({ ok: false, networkErrorCode: 'network_abort' })

      const lateBusy: typeof fetch = async () => {
        await new Promise(resolve => setTimeout(resolve, 20))
        return new Response('busy', { status: 503, statusText: 'Unavailable' })
      }
      const lateStatus = await downloadPdfFromUrl('https://cdn.example/status.pdf', join(dir, 'status.pdf'), {
        timeoutMs: 10,
        fetchImpl: lateBusy,
        fetchRetry: { maxRetries: 1, baseDelayMs: 0, maxDelayMs: 0 },
      })
      expect(lateStatus).toMatchObject({ ok: false, networkErrorCode: 'network_timeout' })

      const lateError: typeof fetch = async () => {
        await new Promise(resolve => setTimeout(resolve, 20))
        throw new Error('network failed')
      }
      const lateFailure = await downloadPdfFromUrl('https://cdn.example/error.pdf', join(dir, 'error.pdf'), {
        timeoutMs: 10,
        fetchImpl: lateError,
        fetchRetry: { maxRetries: 1, baseDelayMs: 0, maxDelayMs: 0 },
      })
      expect(lateFailure).toMatchObject({ ok: false, networkErrorCode: 'network_timeout' })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('derives a one-millisecond budget when neither timeoutMs nor deadline is supplied', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-transfer-'))
    try {
      const failed = await downloadPdfFromUrl('https://cdn.example/default.pdf', join(dir, 'default.pdf'), {
        fetchImpl: async () => { throw new Error('offline') },
        fetchRetry: { maxRetries: 0 },
      })
      expect(failed).toMatchObject({ ok: false, networkErrorCode: 'network_fetch_failed' })

      const withDeadline = await downloadPdfFromUrl('https://cdn.example/deadline.pdf', join(dir, 'deadline.pdf'), {
        deadline: Date.now() + 1_000,
        fetchImpl: async () => new Response(PDF, { status: 200, headers: { 'content-type': 'application/pdf' } }),
        fetchRetry: { maxRetries: 0 },
      })
      expect(withDeadline).toMatchObject({ ok: true })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reports expired deadlines without allocating an attempt and wraps non-fetch failures', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-patent-transfer-'))
    try {
      const expired = await downloadPdfFromUrl('https://cdn.example/x.pdf', join(dir, 'x.pdf'), {
        timeoutMs: 1,
        deadline: Date.now() - 1,
        fetchImpl: async () => { throw new Error('must not be called') },
      })
      expect(expired).toMatchObject({ ok: false, networkErrorCode: 'network_timeout' })
      expect(expired.ok ? '' : expired.error).toContain('单腿预算 1ms')
      expect(expired.ok ? '' : expired.error).not.toContain('实际分配')

      const failed = await downloadPdfFromUrl('https://cdn.example/y.pdf', join(dir, 'y.pdf'), {
        timeoutMs: 1_000,
        fetchImpl: async () => { throw new Error('boom') },
        fetchRetry: { maxRetries: 0 },
      })
      expect(failed).toMatchObject({ ok: false, networkErrorCode: 'network_fetch_failed' })
      expect(failed.ok ? '' : failed.error).toBe('boom')

      const html = await downloadPdfFromUrl('https://cdn.example/z.pdf', join(dir, 'z.pdf'), {
        timeoutMs: 1_000,
        fetchImpl: async () => new Response('<html></html>', { status: 200, headers: { 'content-type': 'text/html' } }),
        fetchRetry: { maxRetries: 0 },
      })
      expect(html).toMatchObject({ ok: false })
      expect(html.ok ? '' : html.error).toContain('unexpected Content-Type')

      const targetDir = join(dir, 'as-dir.pdf')
      await (await import('node:fs/promises')).mkdir(targetDir)
      const writeFailed = await downloadPdfFromUrl('https://cdn.example/w.pdf', targetDir, {
        timeoutMs: 1_000,
        fetchImpl: async () => new Response(PDF, { status: 200, headers: { 'content-type': 'application/pdf' } }),
        fetchRetry: { maxRetries: 0 },
      })
      expect(writeFailed).toMatchObject({ ok: false, networkErrorCode: 'network_fetch_failed' })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
