import { describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { EgoExtractor, type ScriptRun } from '@deepseek-ai/dsh-browser-backend'
import type { Connector } from '../src/protocol/types.ts'
import { ConnectorRegistry } from '../src/runtime/connector-registry.ts'
import { createPaperDownloadTool } from '../src/tool/paper-download.ts'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'

const signal = new AbortController().signal

function pdfFetch(body = '%PDF-1.4 ' + 'x'.repeat(600)): typeof fetch {
  return async () => new Response(new TextEncoder().encode(body), {
    status: 200,
    statusText: 'OK',
    headers: { 'content-type': 'application/pdf' },
  })
}

function failingFetch(status: number): typeof fetch {
  return async () => new Response('', { status, statusText: 'Forbidden' })
}

function registryWith(record: unknown): ConnectorRegistry {
  const registry = new ConnectorRegistry()
  const connector: Connector = {
    id: 'fake',
    name: 'Fake',
    domain: 'literature',
    description: 'fake',
    search: async () => [],
    fetch: async () => record,
  }
  registry.register(connector)
  return registry
}

function extractorWith(run: ScriptRun, options: { guarded?: boolean } = {}): EgoExtractor {
  const extractor = new EgoExtractor({ run })
  return options.guarded === false
    ? extractor
    : Object.assign(extractor, { enforcesPrivateNetworkPolicy: true })
}

/**
 * Run the handler for an already-aborted signal too: fetch and the extractor
 * reject immediately in that case, while a late listener never fires.
 */
function onAbort(signal: AbortSignal | null | undefined, handler: () => void): void {
  if (signal?.aborted === true) {
    handler()
    return
  }
  signal?.addEventListener('abort', handler, { once: true })
}

type ExecuteToolDeps = {
  registry: ConnectorRegistry
  fetchImpl?: typeof fetch
  extractor?: EgoExtractor
  cwd?: string
  /** Override output-directory resolution (used to abort mid-call in cancellation tests). */
  resolveOutputDir?: (outputDir: string | undefined, cwd: string) => string
  /** Caller signal for this call (defaults to a never-aborted shared signal). */
  callSignal?: AbortSignal
  /** Host resolver; defaults to a public address so tests never depend on DNS. */
  resolveHost?: (hostname: string) => Promise<readonly { address: string; family: number }[]>
  /** Leave the production resolver in place instead of injecting a fake. */
  omitResolveHost?: boolean
  /** Override the PDF body cap for tests. */
  maxPdfBytes?: number
}

async function executeTool(args: unknown, deps: ExecuteToolDeps) {
  // Cases place their output dir in a temp root; treat that root as the cwd unless the
  // case injects one, so the confined-path check accepts the temp directory.
  const outputDir = (args as { outputDir?: string }).outputDir
  const cwd = deps.cwd ?? outputDir
  const ctx = new Context()
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  const resolveHost = deps.omitResolveHost === true
    ? undefined
    : deps.resolveHost ?? (async () => [{ address: '93.184.216.34', family: 4 }])
  ctx.tools.register(createPaperDownloadTool({
    ...deps,
    ...(resolveHost === undefined ? {} : { resolveHost }),
    ...(cwd === undefined ? {} : { cwd }),
  }))
  return executeToolFixture(ctx, {
    signal: deps.callSignal ?? signal,
    callId: ToolCallId('pd-1'),
    name: 'paper_download',
    arguments: args,
  })
}

describe('paper_download', () => {
  it('downloads the direct link and reports ok with method direct', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        {
          registry: registryWith({ extra: { pdf_url: 'https://pdf.example/w123.pdf' } }),
          fetchImpl: pdfFetch(),
          extractor: extractorWith(async () => { throw new Error('extractor must not run') }),
        },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { status: string; method?: string; path?: string } }
      expect(value.result.status).toBe('ok')
      expect(value.result.method).toBe('direct')
      expect(value.result.path).toBe(join(dir, 'W123.pdf'))
      const saved = await readFile(join(dir, 'W123.pdf'), 'utf8')
      expect(saved.startsWith('%PDF-')).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('falls back to browser extraction when the direct link fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      let calls = 0
      const fetchImpl = async (input: RequestInfo | URL) => {
        calls += 1
        if (calls === 1) {
          return failingFetch(403)(input)
        }
        return pdfFetch()(input)
      }
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        {
          registry: registryWith({ extra: { pdf_url: 'https://pdf.example/w123.pdf' }, url: 'https://api.openalex.org/works/W123' }),
          fetchImpl,
          extractor: extractorWith(async () => ({ exitCode: 0, stdout: 'EGO_EXTRACT:https://cdn.example/w123.pdf\n', stderr: '', timedOut: false })),
        },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { status: string; method?: string; pdfUrl?: string } }
      expect(value.result.status).toBe('ok')
      expect(value.result.method).toBe('browser')
      expect(value.result.pdfUrl).toBe('https://cdn.example/w123.pdf')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects a loopback record page before starting browser extraction', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const run = vi.fn<ScriptRun>()
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        { registry: registryWith({ url: 'http://127.0.0.1:18080/record' }), extractor: extractorWith(run) },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected failure result')
      const value = result.value as { result: { status: string; error?: string } }
      expect(value.result.status).toBe('failed')
      expect(value.result.error).toContain('browser extraction refused record page')
      expect(value.result.error).toContain('拒绝访问私网地址')
      expect(run).not.toHaveBeenCalled()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects a record page whose hostname resolves to a private address before browser extraction', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const run = vi.fn<ScriptRun>()
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        {
          registry: registryWith({ url: 'https://intranet.example.org/record' }),
          resolveHost: async () => [{ address: '10.0.0.7', family: 4 }],
          extractor: extractorWith(run),
        },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected failure result')
      const value = result.value as { result: { status: string; error?: string } }
      expect(value.result.status).toBe('failed')
      expect(value.result.error).toContain('解析到私网地址')
      expect(run).not.toHaveBeenCalled()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('disables browser extraction when the configured extractor lacks a private-network policy', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const run = vi.fn<ScriptRun>()
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        {
          registry: registryWith({ extra: { pdf_url: 'https://pdf.example/w123.pdf' }, url: 'https://page.example/x' }),
          fetchImpl: failingFetch(403),
          extractor: extractorWith(run, { guarded: false }),
          omitResolveHost: true,
        },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected failure result')
      const value = result.value as { result: { status: string; error?: string } }
      expect(value.result.status).toBe('failed')
      expect(value.result.error).toContain('browser extraction disabled')
      expect(run).not.toHaveBeenCalled()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('validates a public record page hostname before handing it to a guarded extractor', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      let script = ''
      const resolveHost = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }])
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        {
          registry: registryWith({ url: 'https://record.example.org/paper' }),
          resolveHost,
          fetchImpl: pdfFetch(),
          extractor: extractorWith(async (input) => {
            script = input
            return { exitCode: 0, stdout: 'EGO_EXTRACT:https://cdn.example.org/w123.pdf\n', stderr: '', timedOut: false }
          }),
        },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { status: string; method?: string } }
      expect(value.result.status).toBe('ok')
      expect(value.result.method).toBe('browser')
      expect(script).toContain(JSON.stringify('https://record.example.org/paper'))
      expect(resolveHost).toHaveBeenCalledWith('record.example.org')
      expect(resolveHost).toHaveBeenCalledWith('cdn.example.org')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects a private link extracted from the browser channel before fetching it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const fetchImpl = vi.fn<typeof fetch>(pdfFetch())
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        {
          registry: registryWith({ url: 'https://record.example.org/paper' }),
          fetchImpl,
          extractor: extractorWith(async () => ({
            exitCode: 0,
            stdout: 'EGO_EXTRACT:http://169.254.169.254/latest/meta-data\n',
            stderr: '',
            timedOut: false,
          })),
        },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected failure result')
      const value = result.value as { result: { status: string; error?: string } }
      expect(value.result.status).toBe('failed')
      expect(value.result.error).toContain('拒绝访问私网地址')
      expect(fetchImpl).not.toHaveBeenCalled()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reports failed when the direct link fails and the browser finds no PDF', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        {
          registry: registryWith({ extra: { pdf_url: 'https://pdf.example/w123.pdf' }, url: 'https://page.example/x' }),
          fetchImpl: failingFetch(403),
          extractor: extractorWith(async () => ({ exitCode: 0, stdout: 'EGO_EXTRACT:\n', stderr: '', timedOut: false })),
        },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { status: string; error?: string } }
      expect(value.result.status).toBe('failed')
      expect(value.result.error).toContain('browser extraction failed')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reports failed when there is no record page for browser extraction', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        {
          registry: registryWith({ extra: { pdf_url: 'https://pdf.example/w123.pdf' } }),
          fetchImpl: failingFetch(403),
        },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { status: string; error?: string } }
      expect(value.result.status).toBe('failed')
      expect(value.result.error).toContain('no record page')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reports failed when the record carries no PDF link', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        { registry: registryWith({ extra: { title: 'no pdf' } }) },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { status: string; error?: string } }
      expect(value.result.status).toBe('failed')
      expect(value.result.error).toContain('no PDF link')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('resolves a PDF link from a raw source record (arXiv pdf field, no extra)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      let fetched = ''
      const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
        fetched = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
        return pdfFetch()(input)
      })
      // A real connector fetch returns the raw source record (arXiv puts the
      // PDF in `pdf`, OpenAlex in `pdf_url`, Semantic Scholar in
      // `openAccessPdf.url`) — not a ConnectorHit carrying `.extra`.
      const result = await executeTool(
        { db: 'fake', id: '1706.03762', outputDir: dir },
        { registry: registryWith({ id: 'http://arxiv.org/abs/1706.03762v7', pdf: 'http://arxiv.org/pdf/1706.03762v7' }), fetchImpl },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { status: string; method?: string } }
      expect(value.result.status).toBe('ok')
      expect(value.result.method).toBe('direct')
      expect(fetched).toBe('http://arxiv.org/pdf/1706.03762v7')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it.each([
    { field: 'extra.pdf_url', record: { extra: { pdf_url: 'https://pdf.example/a.pdf' } }, url: 'https://pdf.example/a.pdf' },
    { field: 'extra.pdf', record: { extra: { pdf: 'https://pdf.example/b.pdf' } }, url: 'https://pdf.example/b.pdf' },
    { field: 'pdf_url', record: { pdf_url: 'https://pdf.example/c.pdf' }, url: 'https://pdf.example/c.pdf' },
    { field: 'pdf', record: { pdf: 'https://pdf.example/d.pdf' }, url: 'https://pdf.example/d.pdf' },
    {
      field: 'best_oa_location.pdf_url',
      record: { best_oa_location: { pdf_url: 'https://pdf.example/e.pdf' } },
      url: 'https://pdf.example/e.pdf',
    },
    { field: 'open_access.oa_url', record: { open_access: { oa_url: 'https://pdf.example/f.pdf' } }, url: 'https://pdf.example/f.pdf' },
    {
      field: 'primary_location.pdf_url',
      record: { primary_location: { pdf_url: 'https://pdf.example/g.pdf' } },
      url: 'https://pdf.example/g.pdf',
    },
    { field: 'openAccessPdf.url', record: { openAccessPdf: { url: 'https://pdf.example/h.pdf' } }, url: 'https://pdf.example/h.pdf' },
  ])('downloads the direct link carried as $field', async ({ record, url }) => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const fetchImpl = vi.fn(pdfFetch())
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        { registry: registryWith(record), fetchImpl },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { status: string; method?: string } }
      expect(value.result.status).toBe('ok')
      expect(value.result.method).toBe('direct')
      expect(fetchImpl).toHaveBeenCalledWith(url, expect.anything())
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('skips an empty direct-link candidate and uses the next one', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const fetchImpl = vi.fn(pdfFetch())
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        { registry: registryWith({ pdf_url: '', pdf: 'https://pdf.example/next.pdf' }), fetchImpl },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      expect(fetchImpl).toHaveBeenCalledWith('https://pdf.example/next.pdf', expect.anything())
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it.each([
    { field: 'url', record: { url: 'https://page.example/url' }, page: 'https://page.example/url' },
    { field: 'URL', record: { URL: 'https://page.example/upper' }, page: 'https://page.example/upper' },
    { field: 'landing_page_url', record: { landing_page_url: 'https://page.example/landing' }, page: 'https://page.example/landing' },
    {
      field: 'primary_location.landing_page_url',
      record: { primary_location: { landing_page_url: 'https://page.example/primary' } },
      page: 'https://page.example/primary',
    },
    {
      field: 'best_oa_location.landing_page_url',
      record: { best_oa_location: { landing_page_url: 'https://page.example/best' } },
      page: 'https://page.example/best',
    },
    { field: 'id', record: { id: 'https://page.example/id' }, page: 'https://page.example/id' },
  ])('browser-extracts the record page carried as $field', async ({ record, page }) => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      let script = ''
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        {
          registry: registryWith(record),
          fetchImpl: pdfFetch(),
          extractor: extractorWith(async (input) => {
            script = input
            return { exitCode: 0, stdout: 'EGO_EXTRACT:https://cdn.example/w123.pdf\n', stderr: '', timedOut: false }
          }),
        },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { status: string; method?: string } }
      expect(value.result.status).toBe('ok')
      expect(value.result.method).toBe('browser')
      expect(script).toContain(JSON.stringify(page))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('honors the pdfUrl override', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const fetchImpl = vi.fn(pdfFetch())
      const result = await executeTool(
        { db: 'fake', id: 'W123', pdfUrl: 'https://override.example/a.pdf', outputDir: dir },
        { registry: registryWith({ extra: {} }), fetchImpl },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      expect(fetchImpl).toHaveBeenCalledWith('https://override.example/a.pdf', expect.anything())
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('refuses non-http schemes, loopback and private resolutions before fetching', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const fetchImpl = vi.fn(pdfFetch())
      const scheme = await executeTool(
        { db: 'fake', id: 'W1', pdfUrl: 'file:///etc/passwd', outputDir: dir },
        { registry: registryWith({ extra: {} }), fetchImpl },
      )
      expect(scheme.isError).toBe(false)
      expect(JSON.stringify(scheme.value)).toContain('只允许 http/https')

      const loopback = await executeTool(
        { db: 'fake', id: 'W2', pdfUrl: 'http://127.0.0.1/x.pdf', outputDir: dir },
        { registry: registryWith({ extra: {} }), fetchImpl },
      )
      expect(JSON.stringify(loopback.value)).toContain('拒绝访问私网地址')

      const resolvedPrivate = await executeTool(
        { db: 'fake', id: 'W3', pdfUrl: 'https://internal.example.org/x.pdf', outputDir: dir },
        {
          registry: registryWith({ extra: {} }),
          fetchImpl,
          resolveHost: async () => [{ address: '10.0.0.7', family: 4 }],
        },
      )
      expect(JSON.stringify(resolvedPrivate.value)).toContain('解析到私网地址')
      expect(fetchImpl).not.toHaveBeenCalled()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('re-checks every redirect hop', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const redirect: typeof fetch = async () =>
        new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } })
      const result = await executeTool(
        { db: 'fake', id: 'W4', pdfUrl: 'https://public.example/a.pdf', outputDir: dir },
        { registry: registryWith({ extra: {} }), fetchImpl: redirect },
      )
      expect(JSON.stringify(result.value)).toContain('拒绝访问私网地址')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reports a skipped fallback when a pdfUrl override fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const result = await executeTool(
        { db: 'fake', id: 'W123', pdfUrl: 'https://override.example/a.pdf', outputDir: dir },
        { registry: registryWith({ url: 'https://page.example/x' }), fetchImpl: failingFetch(403) },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { status: string; error?: string; pdfUrl?: string } }
      expect(value.result.status).toBe('failed')
      expect(value.result.error).toContain('record-page fallback skipped for the pdfUrl override')
      expect(value.result.pdfUrl).toBe('https://override.example/a.pdf')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects an unknown db', async () => {
    const result = await executeTool({ db: 'nope', id: 'W123' }, { registry: registryWith({}) })
    expect(result.isError).toBe(true)
    expect(result.error?.info).toMatchObject({ name: 'LiteratureToolError', code: 'invalid_tool_input' })
    expect(result.error?.message).toBe('No database "nope". Available: fake. Use paper_list_sources.')
  })

  it('rejects an empty db or id', async () => {
    const result = await executeTool({ db: ' ', id: 'W123' }, { registry: registryWith({}) })
    expect(result.isError).toBe(true)
    expect(result.error?.message).toBe('db and id must be non-empty.')
    const emptyId = await executeTool({ db: 'fake', id: '' }, { registry: registryWith({}) })
    expect(emptyId.isError).toBe(true)
    expect(emptyId.error?.message).toBe('db and id must be non-empty.')
  })

  it('rejects an out-of-range timeoutMs', async () => {
    const result = await executeTool({ db: 'fake', id: 'W123', timeoutMs: 0 }, { registry: registryWith({}) })
    expect(result.isError).toBe(true)
    expect(result.error?.message).toBe('timeoutMs must be an integer between 1 and 300000')
    const tooBig = await executeTool({ db: 'fake', id: 'W123', timeoutMs: 300001 }, { registry: registryWith({}) })
    expect(tooBig.isError).toBe(true)
    expect(tooBig.error?.message).toBe('timeoutMs must be an integer between 1 and 300000')
    const fractional = await executeTool({ db: 'fake', id: 'W123', timeoutMs: 1.5 }, { registry: registryWith({}) })
    expect(fractional.isError).toBe(true)
    expect(fractional.error?.message).toBe('timeoutMs must be an integer between 1 and 300000')
  })

  it('rejects an HTML shell page from the direct link', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const htmlFetch: typeof fetch = async () => new Response('<html><body>shell</body></html>', {
        status: 200,
        statusText: 'OK',
        headers: { 'content-type': 'text/html' },
      })
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        { registry: registryWith({ extra: { pdf_url: 'https://pdf.example/x.pdf' } }), fetchImpl: htmlFetch },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { status: string; error?: string } }
      expect(value.result.status).toBe('failed')
      expect(value.result.error).toContain('Content-Type')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects a too-small direct response', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const smallFetch: typeof fetch = async () => new Response('tiny', {
        status: 200,
        statusText: 'OK',
        headers: { 'content-type': 'application/pdf' },
      })
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        { registry: registryWith({ extra: { pdf_url: 'https://pdf.example/x.pdf' } }), fetchImpl: smallFetch },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { status: string; error?: string } }
      expect(value.result.status).toBe('failed')
      expect(value.result.error).toContain('too small')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects a body without the PDF magic', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const badMagic: typeof fetch = async () => new Response('x'.repeat(600), {
        status: 200,
        statusText: 'OK',
        headers: { 'content-type': 'application/pdf' },
      })
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        { registry: registryWith({ extra: { pdf_url: 'https://pdf.example/x.pdf' } }), fetchImpl: badMagic },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { status: string; error?: string } }
      expect(value.result.status).toBe('failed')
      expect(value.result.error).toContain('magic')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reports failed when the fetch throws a non-Error', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const throwingFetch: typeof fetch = async () => { throw 'plain failure' }
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        { registry: registryWith({ extra: { pdf_url: 'https://pdf.example/x.pdf' } }), fetchImpl: throwingFetch },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { status: string; error?: string } }
      expect(value.result.status).toBe('failed')
      expect(value.result.error).toContain('plain failure')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects a PDF response body above the configured byte cap', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        {
          registry: registryWith({ extra: { pdf_url: 'https://pdf.example/x.pdf' } }),
          fetchImpl: pdfFetch(),
          maxPdfBytes: 10,
        },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { status: string; error?: string } }
      expect(value.result.status).toBe('failed')
      expect(value.result.error).toContain('PDF response exceeds 10 bytes')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('handles a response without a readable body stream', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const noBody: typeof fetch = async () => new Response(null, {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      })
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        { registry: registryWith({ extra: { pdf_url: 'https://pdf.example/x.pdf' } }), fetchImpl: noBody },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { status: string; error?: string } }
      expect(value.result.status).toBe('failed')
      expect(value.result.error).toContain('too small')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects a no-body response above a zero byte cap', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const noBody: typeof fetch = async () => new Response(null, { status: 200 })
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        { registry: registryWith({ extra: { pdf_url: 'https://pdf.example/x.pdf' } }), fetchImpl: noBody, maxPdfBytes: -1 },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { status: string; error?: string } }
      expect(value.result.status).toBe('failed')
      expect(value.result.error).toContain('PDF response exceeds -1 bytes')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('ignores a stream cancel failure when the body exceeds the cap', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.enqueue(new TextEncoder().encode('%PDF-1.4 ' + 'x'.repeat(600)))
        },
        cancel() {
          throw new Error('cancel failed')
        },
      })
      const failingCancel: typeof fetch = async () => new Response(stream, {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      })
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        { registry: registryWith({ extra: { pdf_url: 'https://pdf.example/x.pdf' } }), fetchImpl: failingCancel, maxPdfBytes: 10 },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { status: string; error?: string } }
      expect(value.result.status).toBe('failed')
      expect(value.result.error).toContain('PDF response exceeds 10 bytes')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reports a structured network error code for a TLS failure', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const tlsFailure: typeof fetch = async () => {
        throw new Error('certificate verify failed')
      }
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        { registry: registryWith({ extra: { pdf_url: 'https://pdf.example/x.pdf' } }), fetchImpl: tlsFailure },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { status: string; error?: string; errorCode?: string } }
      expect(value.result.status).toBe('failed')
      expect(value.result.errorCode).toBe('network_tls_error')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('does not fall back to the process-global fetch when no fetchImpl is injected', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    const globalFetch = globalThis.fetch
    const spy = vi.fn<typeof fetch>(pdfFetch())
    try {
      globalThis.fetch = spy
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        { registry: registryWith({ extra: { pdf_url: 'https://pdf.example/x.pdf' } }) },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected failure result')
      const value = result.value as { result: { status: string } }
      expect(value.result.status).toBe('failed')
      expect(spy).not.toHaveBeenCalled()
    } finally {
      globalThis.fetch = globalFetch
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('treats a whitespace-only pdfUrl override as absent', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const result = await executeTool(
        { db: 'fake', id: 'W123', pdfUrl: '   ', outputDir: dir },
        { registry: registryWith({ extra: { pdf_url: 'https://pdf.example/x.pdf' } }), fetchImpl: pdfFetch() },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { status: string } }
      expect(value.result.status).toBe('ok')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reports failed when the browser extraction itself fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        {
          registry: registryWith({ extra: { pdf_url: 'https://pdf.example/w123.pdf' }, url: 'https://page.example/x' }),
          fetchImpl: failingFetch(403),
          extractor: extractorWith(async () => ({ exitCode: 1, stdout: '', stderr: 'boom', timedOut: false })),
        },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { status: string; error?: string } }
      expect(value.result.status).toBe('failed')
      expect(value.result.error).toContain('browser extraction failed: ego-browser exited 1: boom')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reports failed when the browser-extracted link also fails to download', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        {
          registry: registryWith({ extra: { pdf_url: 'https://pdf.example/w123.pdf' }, url: 'https://page.example/x' }),
          fetchImpl: failingFetch(403),
          extractor: extractorWith(async () => ({ exitCode: 0, stdout: 'EGO_EXTRACT:https://cdn.example/w123.pdf\n', stderr: '', timedOut: false })),
        },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { status: string; error?: string; pdfUrl?: string } }
      expect(value.result.status).toBe('failed')
      expect(value.result.error).toContain('HTTP 403')
      expect(value.result.pdfUrl).toBe('https://cdn.example/w123.pdf')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('renders the retry link for a failed download', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const ctx = new Context()
      await ctx.plugin(MemorySessionDataService)
      await ctx.plugin(SessionProjectionRegistry)
      await ctx.plugin(SystemPrompt)
      await ctx.plugin(ToolRuntime)
      await ctx.plugin(NativeToolRegistry)
      ctx.tools.register(createPaperDownloadTool({
        registry: registryWith({ extra: { pdf_url: 'https://pdf.example/x.pdf' } }),
        fetchImpl: failingFetch(403),
        cwd: dir,
      }))
      const result = await executeToolFixture(ctx, {
        signal,
        callId: ToolCallId('pd-2'),
        name: 'paper_download',
        arguments: { db: 'fake', id: 'W123', outputDir: dir },
      })
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const text = result.content.filter(b => b.type === 'text').map(b => b.text ?? '').join('')
      expect(text).toContain('可手动重试')
      expect(text).toContain('https://pdf.example/x.pdf')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('names an empty catalog in the unknown-db error', async () => {
    const empty = new ConnectorRegistry()
    const result = await executeTool({ db: 'nope', id: 'W123' }, { registry: empty })
    expect(result.isError).toBe(true)
    expect(result.error?.message).toBe('No database "nope". Available: (none registered). Use paper_list_sources.')
  })

  it('treats a null content-type header as not-html', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const nullType: typeof fetch = async () => new Response(new TextEncoder().encode('%PDF-1.4 ' + 'x'.repeat(600)), {
        status: 200,
        statusText: 'OK',
      })
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        { registry: registryWith({ extra: { pdf_url: 'https://pdf.example/x.pdf' } }), fetchImpl: nullType },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { status: string } }
      expect(value.result.status).toBe('ok')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('enforces the timeoutMs cap on a hanging download', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      // The mock fetch hangs until the abort signal fires (real fetch aborts on the same signal).
      const hangingFetch = (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<never>((_resolve, reject) => {
          const signal = init?.signal
          onAbort(signal, () => {
            reject(signal?.reason instanceof Error ? signal.reason : new Error('aborted'))
          })
        })
      const result = await executeTool(
        { db: 'fake', id: 'W123', timeoutMs: 20, outputDir: dir },
        { registry: registryWith({ extra: { pdf_url: 'https://pdf.example/x.pdf' } }), fetchImpl: hangingFetch },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { status: string; error?: string } }
      expect(value.result.status).toBe('failed')
      expect(value.result.error).toMatch(/time/i)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('enforces the whole-call deadline while the connector record fetch hangs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const registry = new ConnectorRegistry()
      registry.register({
        id: 'fake',
        name: 'Fake',
        domain: 'literature',
        description: 'fake',
        search: async () => [],
        fetch: async (_id, options) => new Promise<never>((_resolve, reject) => {
          onAbort(options?.signal, () => { reject(new Error('aborted by deadline')) })
        }),
      })
      const result = await executeTool(
        { db: 'fake', id: 'W123', timeoutMs: 20, outputDir: dir },
        { registry, fetchImpl: pdfFetch() },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { status: string; error?: string } }
      expect(value.result.status).toBe('failed')
      expect(value.result.error).toBe('paper_download timed out after 20ms')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('enforces the whole-call deadline during browser extraction', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const extractor = extractorWith(async (_script, options) => {
        await new Promise<void>((resolve) => {
          onAbort(options?.signal, () => { resolve() })
        })
        return { exitCode: null, stdout: '', stderr: '', timedOut: true }
      })
      const result = await executeTool(
        { db: 'fake', id: 'W123', timeoutMs: 20, outputDir: dir },
        {
          registry: registryWith({ url: 'https://record.example/x' }),
          extractor,
        },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { status: string; error?: string } }
      expect(value.result.status).toBe('failed')
      expect(value.result.error).toBe('paper_download timed out after 20ms')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reports failed when the connector has no fetch implementation', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const registry = new ConnectorRegistry()
      registry.register({
        id: 'nofetch',
        name: 'NoFetch',
        domain: 'literature',
        description: 'no fetch',
        search: async () => [],
      })
      const result = await executeTool(
        { db: 'nofetch', id: 'W123', outputDir: dir },
        { registry, fetchImpl: pdfFetch() },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { status: string; error?: string } }
      expect(value.result.status).toBe('failed')
      expect(value.result.error).toContain('no PDF link')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reports an actionable rate-limit message when the connector fetch fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const registry = new ConnectorRegistry()
      registry.register({
        id: 'arxiv',
        name: 'arXiv',
        domain: 'literature',
        description: 'arxiv',
        search: async () => [],
        fetch: async () => {
          throw new Error('HTTP 429 Too Many Requests')
        },
      })
      const result = await executeTool(
        { db: 'arxiv', id: '1706.03762', outputDir: dir },
        { registry, fetchImpl: pdfFetch() },
      )
      expect(result.isError).toBe(true)
      const message = result.content.filter(b => b.type === 'text').map(b => b.text ?? '').join('')
      expect(message).toContain('rate limiting')
      expect(message).toContain('arXiv allows ~1 request every 3s')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('reports a non-rate-limit connector failure with the source name', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const registry = new ConnectorRegistry()
      registry.register({
        id: 'fake',
        name: 'Fake',
        domain: 'literature',
        description: 'fake',
        search: async () => [],
        fetch: async () => {
          throw new Error('upstream exploded')
        },
      })
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        { registry, fetchImpl: pdfFetch() },
      )
      expect(result.isError).toBe(true)
      const message = result.content.filter(b => b.type === 'text').map(b => b.text ?? '').join('')
      expect(message).toContain('Fake returned an error: upstream exploded')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('propagates caller cancellation during the connector fetch', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const controller = new AbortController()
      const registry = new ConnectorRegistry()
      registry.register({
        id: 'fake',
        name: 'Fake',
        domain: 'literature',
        description: 'fake',
        search: async () => [],
        fetch: async () => {
          controller.abort(new Error('cancelled during record fetch'))
          throw new Error('cancelled during record fetch')
        },
      })
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        { registry, fetchImpl: pdfFetch(), callSignal: controller.signal },
      )
      expect(result.isError).toBe(true)
      expect(result.error?.message).toBe('cancelled during record fetch')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('propagates a caller abort that lands before record resolution when the connector has no fetch', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const controller = new AbortController()
      const registry = new ConnectorRegistry()
      registry.register({
        id: 'fake',
        name: 'Fake',
        domain: 'literature',
        description: 'fake',
        search: async () => [],
      })
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        {
          registry,
          callSignal: controller.signal,
          resolveOutputDir: () => {
            controller.abort('cancelled before record lookup')
            return dir
          },
        },
      )
      expect(result.isError).toBe(true)
      expect(result.error?.message).toBe('request aborted')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('propagates caller cancellation during the PDF fetch', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const controller = new AbortController()
      const abortingFetch: typeof fetch = async () => {
        controller.abort(new Error('cancelled during pdf fetch'))
        throw new Error('cancelled during pdf fetch')
      }
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: dir },
        {
          registry: registryWith({ extra: { pdf_url: 'https://pdf.example/x.pdf' } }),
          fetchImpl: abortingFetch,
          callSignal: controller.signal,
        },
      )
      expect(result.isError).toBe(true)
      expect(result.error?.message).toBe('cancelled during pdf fetch')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('percent-encodes path separators in the paper id so file names stay distinct', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const result = await executeTool(
        { db: 'fake', id: 'W123/456', outputDir: dir },
        { registry: registryWith({ extra: { pdf_url: 'https://pdf.example/x.pdf' } }), fetchImpl: pdfFetch() },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { result: { path?: string } }
      expect(value.result.path).toBe(join(dir, 'W123%2F456.pdf'))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('escapes Windows-reserved device names and trailing dots', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const run = async (id: string): Promise<string | undefined> => {
        const result = await executeTool(
          { db: 'fake', id, outputDir: dir },
          { registry: registryWith({ extra: { pdf_url: 'https://pdf.example/x.pdf' } }), fetchImpl: pdfFetch() },
        )
        if (result.isError) throw new Error('expected success')
        return (result.value as { result: { path?: string } }).result.path
      }
      expect(await run('CON')).toBe(join(dir, '_CON.pdf'))
      expect(await run('W123.')).toBe(join(dir, 'W123%2E.pdf'))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects an output dir outside the working directory', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const result = await executeTool(
        { db: 'fake', id: 'W123', outputDir: '../outside' },
        { registry: registryWith({ extra: { pdf_url: 'https://pdf.example/x.pdf' } }), fetchImpl: pdfFetch(), cwd },
      )
      expect(result.isError).toBe(true)
      expect(result.error?.info).toMatchObject({ name: 'LiteratureToolError', code: 'invalid_tool_input' })
      expect(result.error?.message).toContain('输出目录 越出工作目录')
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })

  it('falls back to process.cwd() when no working directory is injected', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const result = await executeTool(
        { db: 'fake', id: 'W123' },
        {
          registry: registryWith({ extra: { pdf_url: 'https://pdf.example/x.pdf' } }),
          fetchImpl: pdfFetch(),
          resolveOutputDir: () => dir,
        },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { outputDir: string }
      expect(value.outputDir).toBe(dir)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('defaults the output dir to <cwd>/论文原文/YYYY-MM-DD', async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'dsh-paper-'))
    try {
      const result = await executeTool(
        { db: 'fake', id: 'W123' },
        { registry: registryWith({ extra: { pdf_url: 'https://pdf.example/x.pdf' } }), fetchImpl: pdfFetch(), cwd },
      )
      expect(result.isError).toBe(false)
      if (result.isError) throw new Error('expected success')
      const value = result.value as { outputDir: string }
      expect(value.outputDir).toContain(join(cwd, '论文原文'))
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })
})
