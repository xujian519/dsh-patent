import { readFileSync, readdirSync, truncateSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SubprocessHandle, SubprocessOutcome, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import {
  DEFAULT_OPEN_CAD_STUDIO_TIMEOUT_MS,
  findOpenCadStudio,
  renderCadBaseDrawingPlot,
} from '../src/figure/cad-base-drawing-adapter-runtime.ts'
import type {
  CadBaseDrawingRenderOptions,
  CadBaseDrawingRenderOutcome,
  CadBaseDrawingRenderSpec,
} from '../src/figure/cad-base-drawing-adapter-runtime.ts'
import type { SubprocessSpawner } from '../src/figure/subprocess-render.ts'
import { MAX_PLOT_SVG_BYTES } from '../src/figure/cad-base-drawing-adapter.ts'
import { MAX_PLOT_RESPONSE_BYTES } from '../src/figure/cad-base-drawing-adapter-runtime.ts'

/** 存在的可执行文件占位（findOpenCadStudio 只做 existsSync 检查，测试不真的执行它）。 */
const EXECUTABLE = fileURLToPath(import.meta.url)

const BOUNDS = { min: [10, 20, 0], max: [110, 70, 0] }

/** 通过全部 SVG 后置校验的最小产物：整页白底 + 黑线 + 四边留白。 */
const OUTLINED_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="297mm" height="210mm" viewBox="0 0 297 210">',
  '<rect x="0" y="0" width="297" height="210" fill="#ffffff"/>',
  '<path d="M 20 20 L 60 20 L 60 40 Z" fill="none" stroke="#000000" stroke-width="0.5"/>',
  '</svg>',
].join('')

const PDF_BYTES = '%PDF-1.7\nbody'

type ServeContext = {
  respond(value: unknown): void
  raw(text: string): void
  write(text: string): void
  end(): void
  stderr(text: string): void
}

type ExportResult = {
  exitCode: number | null
  signal?: NodeJS.Signals | null
  stderr?: string
  write?: 'dxf' | 'empty' | 'none'
  /** 挂起直到子进程信号中止再以 SIGTERM 结算，用于覆盖导出期间超时/取消。 */
  hang?: boolean
}

type FakeBehaviour = {
  banner?: string | null
  bannerPrefix?: string
  bannerNoNewline?: string
  serve?: (request: Record<string, unknown>, ctx: ServeContext) => void
  export?: (argv: readonly string[]) => ExportResult
  omitPipes?: boolean
  spawnThrows?: boolean
  emitStdinError?: boolean
  serveDoneRejects?: boolean
  serveDoneRejectsImmediately?: boolean
  delayedWriteErrorMs?: number
  onServeSpawn?: () => void
}

function fakeSubprocess(behaviour: FakeBehaviour = {}): {
  spawner: SubprocessSpawner
  spawns: SubprocessSpawnSpec[]
  requests: Record<string, unknown>[]
  terminations: { count: number }
} {
  const spawns: SubprocessSpawnSpec[] = []
  const requests: Record<string, unknown>[] = []
  const terminations = { count: 0 }
  const spawner: SubprocessSpawner = {
    spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
      if (behaviour.spawnThrows === true) throw new Error('spawn exploded')
      spawns.push(spec)
      if (spec.argv.includes('--export')) {
        const target = spec.argv[3] as string
        const result = behaviour.export?.(spec.argv) ?? { exitCode: 0, write: 'dxf' }
        if (result.write === 'dxf') writeFileSync(target, 'DXF')
        if (result.write === 'empty') writeFileSync(target, '')
        const stderr = result.stderr ?? ''
        const done = result.hang === true
          ? new Promise<SubprocessOutcome>((resolve) => {
            const finish = (): void => { resolve({ exitCode: null, signal: 'SIGTERM' }) }
            if (spec.signal?.aborted === true) finish()
            else spec.signal?.addEventListener('abort', finish, { once: true })
          })
          : Promise.resolve({ exitCode: result.exitCode, signal: result.signal ?? null })
        return {
          stdin: undefined,
          stdout: undefined,
          stderr: undefined,
          control: undefined,
          collected: { stderr: { readFrom: () => ({ text: stderr, nextOffset: stderr.length, lossy: false }) } },
          done,
          terminate() {},
          waitForExit: () => Promise.resolve(true),
        }
      }
      const stdout = new PassThrough()
      const pass = new PassThrough()
      const stdin: Writable = behaviour.delayedWriteErrorMs === undefined
        ? pass
        : new Writable({
          write(_chunk: Buffer, _encoding: BufferEncoding, callback: (error?: Error | null) => void) {
            setTimeout(() => { callback(new Error('write failed')) }, behaviour.delayedWriteErrorMs)
          },
        })
      let stderrText = ''
      let ended = false
      let settle: (outcome: SubprocessOutcome) => void = () => undefined
      let rejectDone: (reason: Error) => void = () => undefined
      const done = behaviour.serveDoneRejectsImmediately === true
        ? Promise.reject(new Error('spawn exploded'))
        : new Promise<SubprocessOutcome>((resolve, reject) => { settle = resolve; rejectDone = reject })
      const close = (outcome: SubprocessOutcome): void => {
        if (ended) return
        ended = true
        stdout.end()
        if (behaviour.serveDoneRejects === true) rejectDone(new Error('cleanup failed'))
        else if (behaviour.serveDoneRejectsImmediately !== true) settle(outcome)
      }
      const ctx: ServeContext = {
        respond(value) { ctx.raw(JSON.stringify(value)) },
        raw(text) { if (!ended) stdout.write(`${text}\n`) },
        write(text) { if (!ended) stdout.write(text) },
        end() { close({ exitCode: 0, signal: null }) },
        stderr(text) { stderrText += text },
      }
      let buffer = ''
      pass.on('data', (chunk: Buffer) => {
        buffer += chunk.toString('utf8')
        let newline = buffer.indexOf('\n')
        while (newline >= 0) {
          const line = buffer.slice(0, newline)
          buffer = buffer.slice(newline + 1)
          if (line !== '') {
            const request = JSON.parse(line) as Record<string, unknown>
            requests.push(request)
            behaviour.serve?.(request, ctx)
          }
          newline = buffer.indexOf('\n')
        }
      })
      if (behaviour.emitStdinError === true) {
        setTimeout(() => { stdin.emit('error', new Error('pipe broke')) }, 0)
      }
      if (behaviour.bannerNoNewline !== undefined) {
        stdout.write(behaviour.bannerNoNewline)
        close({ exitCode: 0, signal: null })
      } else if (behaviour.banner !== null) {
        if (behaviour.bannerPrefix !== undefined) stdout.write(behaviour.bannerPrefix)
        ctx.raw(behaviour.banner ?? JSON.stringify({ ok: true, ready: true, version: '2026.53' }))
      }
      behaviour.onServeSpawn?.()
      spec.signal?.addEventListener('abort', () => {
        close({ exitCode: null, signal: 'SIGTERM' })
      }, { once: true })
      const omit = behaviour.omitPipes === true
      return {
        stdin: omit ? undefined : stdin,
        stdout: omit ? undefined : stdout,
        stderr: undefined,
        control: undefined,
        collected: { stderr: { readFrom: () => ({ text: stderrText, nextOffset: stderrText.length, lossy: false }) } },
        done,
        terminate() { terminations.count += 1; close({ exitCode: 0, signal: null }) },
        waitForExit: () => Promise.resolve(true),
      }
    },
  }
  return { spawner, spawns, requests, terminations }
}

type StandardOptions = {
  readonly writeOutput?: boolean
  readonly outputContent?: string
  readonly openResponse?: unknown
  readonly auditResponse?: unknown
  readonly plotResponse?: unknown
}

function standardServe(options: StandardOptions = {}): (request: Record<string, unknown>, ctx: ServeContext) => void {
  return (request, ctx) => {
    if (request['op'] === 'open') {
      ctx.respond(options.openResponse ?? { ok: true, total: 3 })
      return
    }
    if (request['op'] === 'audit') {
      ctx.respond(options.auditResponse ?? { ok: true, document_id: 1, bounds: BOUNDS })
      return
    }
    if (request['protocol'] === 1 && request['op'] === 'plot') {
      const path = String(request['path'])
      if (options.writeOutput !== false) writeFileSync(path, options.outputContent ?? OUTLINED_SVG)
      ctx.respond(options.plotResponse ?? { ok: true, result: { path, pages: 1, page_sizes: [[297, 210]] } })
      return
    }
    ctx.respond({ ok: false, error: 'unexpected request' })
  }
}

const OPTIONS: CadBaseDrawingRenderOptions = { executable: EXECUTABLE, renderTimeoutMs: 5_000 }

let tempDirs: string[] = []

afterEach(async () => {
  vi.unstubAllEnvs()
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true })
  tempDirs = []
})

async function workDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'cad-base-runtime-'))
  tempDirs.push(dir)
  return dir
}

async function run(
  spawner: SubprocessSpawner,
  dir: string,
  overrides: Partial<CadBaseDrawingRenderSpec> = {},
  options: CadBaseDrawingRenderOptions = OPTIONS,
): Promise<CadBaseDrawingRenderOutcome> {
  return renderCadBaseDrawingPlot(spawner, {
    sourcePath: join(dir, 'source.dwg'),
    outputPath: join(dir, 'out.svg'),
    ...overrides,
  }, options)
}

describe('CAD base drawing adapter runtime', () => {
  it('renders an outlined monochrome SVG through the serve protocol', async () => {
    const dir = await workDir()
    const { spawner, spawns, requests, terminations } = fakeSubprocess({ serve: standardServe() })
    const outcome = await run(spawner, dir)
    expect(terminations.count).toBeGreaterThanOrEqual(1)
    expect(readFileSync(join(dir, 'out.svg'), 'utf8')).toContain('stroke="#000000"')
    expect(readdirSync(dir).filter(name => name.includes('.tmp'))).toEqual([])
    expect(outcome).toMatchObject({
      ok: true,
      path: join(dir, 'out.svg'),
      pages: 1,
      pageSizesMm: [[297, 210]],
      serverVersion: '2026.53',
      usedDxfFallback: false,
      bounds: [10, 20, 110, 70],
      window: [5, 17.5, 115, 72.5],
    })
    if (outcome.ok) {
      expect(outcome.checks.every(check => check.ok)).toBe(true)
      expect(outcome.checks.map(check => check.name)).toContain('svg-margins')
    }
    expect(spawns).toHaveLength(1)
    expect(spawns[0]?.argv).toEqual([EXECUTABLE, '--serve'])
    expect(spawns[0]?.stdio).toEqual({ stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: 100_000 } })
    expect(requests.map(request => request['op'])).toEqual(['open', 'audit', 'plot'])
    expect(String(requests[2]?.['path'])).toMatch(/\.tmp\.svg$/)
    expect(requests[2]).toMatchObject({
      protocol: 1,
      op: 'plot',
      document_id: 1,
      layout: 'Model',
      area: 'window',
      window: [5, 17.5, 115, 72.5],
      paper: 'ISO_A4_(210.00_x_297.00_MM)',
      fit: true,
      center: true,
      plot_style: 'monochrome.ctb',
      text_as_outlines: true,
    })
    expect(DEFAULT_OPEN_CAD_STUDIO_TIMEOUT_MS).toBe(120_000)
  })

  it('omits text_as_outlines for PDF output and checks the PDF header', async () => {
    const dir = await workDir()
    const { spawner, requests } = fakeSubprocess({
      serve: standardServe({ outputContent: PDF_BYTES, plotResponse: { ok: true, result: { path: 'x', pages: 2, page_sizes: [[297, 210], [210, 297]] } } }),
    })
    const outcome = await run(spawner, dir, { outputPath: join(dir, 'out.pdf') })
    expect(outcome.ok).toBe(true)
    if (outcome.ok) {
      expect(outcome.pages).toBe(2)
      expect(outcome.pageSizesMm).toEqual([[297, 210], [210, 297]])
      expect(outcome.checks.map(check => check.name)).toEqual(['pdf-signature'])
    }
    expect(requests[2]?.['text_as_outlines']).toBeUndefined()
    expect('text_as_outlines' in (requests[2] ?? {})).toBe(false)
  })

  it('tolerates plot results without pages or page sizes and banners without a version', async () => {
    const dir = await workDir()
    for (const plotResponse of [{ ok: true, result: {} }, { ok: true }]) {
      const { spawner } = fakeSubprocess({
        banner: JSON.stringify({ ok: true, ready: true }),
        serve: standardServe({ plotResponse }),
      })
      const outcome = await run(spawner, dir)
      expect(outcome).toMatchObject({ ok: true, pages: 0, pageSizesMm: [], serverVersion: 'unknown' })
    }
  })

  it('falls back to a temporary DXF when serve cannot open the DWG', async () => {
    const dir = await workDir()
    let opens = 0
    const standard = standardServe()
    const { spawner, spawns, requests } = fakeSubprocess({
      serve: (request, ctx) => {
        if (request['op'] === 'open') {
          opens += 1
          if (opens === 1) {
            ctx.respond({ ok: false, error: 'open: Parse error: Ignored a record of unused DWG object type 54' })
            return
          }
        }
        standard(request, ctx)
      },
    })
    const before = new Set(readdirSync(tmpdir()).filter(name => name.startsWith('dsh-cad-base-')))
    const outcome = await run(spawner, dir)
    expect(outcome).toMatchObject({ ok: true, usedDxfFallback: true })
    const leftover = readdirSync(tmpdir()).filter(name => name.startsWith('dsh-cad-base-') && !before.has(name))
    expect(leftover).toEqual([])
    const exportSpawn = spawns.find(spec => spec.argv.includes('--export'))
    expect(exportSpawn?.argv.slice(0, 3)).toEqual([EXECUTABLE, '--export', join(dir, 'source.dwg')])
    expect(exportSpawn?.argv[3]).toMatch(/source\.dxf$/)
    const openRequests = requests.filter(request => request['op'] === 'open')
    expect(openRequests).toHaveLength(2)
    expect(String(openRequests[1]?.['path'])).toMatch(/source\.dxf$/)
  })

  it('reports every DXF fallback export failure shape', async () => {
    const dir = await workDir()
    const serve = standardServe({ openResponse: { ok: false, error: 'open failed' } })
    const cases: Array<{ result: ExportResult; expected: string }> = [
      { result: { exitCode: 3, stderr: 'export: would lose MTEXT' }, expected: '--export 退出码 3：export: would lose MTEXT' },
      { result: { exitCode: 1 }, expected: '--export 退出码 1' },
      { result: { exitCode: 0, write: 'empty' }, expected: '--export 未写出非空 DXF' },
      { result: { exitCode: 0, write: 'none' }, expected: '--export 产物不可读' },
    ]
    for (const { result, expected } of cases) {
      const { spawner } = fakeSubprocess({ serve, export: () => result })
      const outcome = await run(spawner, dir)
      expect(outcome.ok).toBe(false)
      if (!outcome.ok) {
        expect(outcome.code).toBe('render_failed')
        expect(outcome.error).toContain('DXF 回退导出也失败')
        expect(outcome.error).toContain(expected)
      }
    }
  })

  it('reports when the fallback DXF also fails to open', async () => {
    const dir = await workDir()
    const { spawner } = fakeSubprocess({
      serve: (request, ctx) => {
        if (request['op'] === 'open') {
          ctx.respond({ ok: false, error: request['path'] === join(dir, 'source.dwg') ? 'first error' : 'second error' })
        }
      },
    })
    const outcome = await run(spawner, dir)
    expect(outcome).toMatchObject({ ok: false, code: 'render_failed' })
    if (!outcome.ok) {
      expect(outcome.error).toContain('first error')
      expect(outcome.error).toContain('DXF 回退文件也无法打开：second error')
    }
  })

  it('does not fall back for DXF sources', async () => {
    const dir = await workDir()
    const { spawner, spawns } = fakeSubprocess({ serve: standardServe({ openResponse: { ok: false, error: 'bad dxf' } }) })
    const outcome = await run(spawner, dir, { sourcePath: join(dir, 'source.dxf') })
    expect(outcome).toMatchObject({ ok: false, code: 'render_failed' })
    if (!outcome.ok) expect(outcome.error).toBe(`OpenCADStudio 无法打开 ${join(dir, 'source.dxf')}：bad dxf`)
    expect(spawns.some(spec => spec.argv.includes('--export'))).toBe(false)
  })

  it('reports audit failures and malformed audit payloads', async () => {
    const dir = await workDir()
    const cases: Array<{ auditResponse: unknown; expected: string }> = [
      { auditResponse: { ok: false, error: 'audit broken' }, expected: 'OpenCADStudio 审计失败（缺少有效的 document_id）：audit broken' },
      { auditResponse: { ok: false }, expected: 'OpenCADStudio 审计失败（缺少有效的 document_id）：未知错误' },
      { auditResponse: { ok: false, document_id: 1, status: 'failed' }, expected: 'OpenCADStudio 审计失败（缺少有效的 bounds）：failed' },
      { auditResponse: { ok: true, document_id: 'one', bounds: BOUNDS }, expected: '缺少有效的 document_id' },
      { auditResponse: { ok: true, document_id: 1, bounds: null }, expected: 'OpenCADStudio 审计失败（缺少有效的 bounds）：未知错误' },
      { auditResponse: { ok: true, document_id: 1, bounds: { min: [1], max: [2, 3] } }, expected: 'OpenCADStudio 审计失败（缺少有效的 bounds）：未知错误' },
      { auditResponse: { ok: true, document_id: 1, bounds: { min: [1, 1], max: [1, 1] } }, expected: '绘图范围必须满足' },
    ]
    for (const { auditResponse, expected } of cases) {
      const { spawner } = fakeSubprocess({ serve: standardServe({ auditResponse }) })
      const outcome = await run(spawner, dir)
      expect(outcome).toMatchObject({ ok: false, code: 'render_failed' })
      if (!outcome.ok) expect(outcome.error).toContain(expected)
    }
  })

  it('reports plot failures, missing outputs, empty outputs, and invalid outputs', async () => {
    const dir = await workDir()
    const failing: Array<{ options: StandardOptions; expected: string }> = [
      { options: { plotResponse: { ok: false, error: 'plot broken' } }, expected: 'plot 失败：plot broken' },
      { options: { plotResponse: { ok: false } }, expected: 'plot 失败：未知错误' },
      { options: { writeOutput: false }, expected: '未生成输出文件' },
      { options: { outputContent: '' }, expected: '输出文件为空' },
    ]
    let caseIndex = 0
    for (const { options, expected } of failing) {
      caseIndex += 1
      const { spawner } = fakeSubprocess({ serve: standardServe(options) })
      const outcome = await run(spawner, dir, { outputPath: join(dir, `fail-${String(caseIndex)}.svg`) })
      expect(outcome).toMatchObject({ ok: false, code: 'render_failed' })
      if (!outcome.ok) expect(outcome.error).toContain(expected)
    }
    const invalid = fakeSubprocess({
      serve: standardServe({
        outputContent: '<svg xmlns="http://www.w3.org/2000/svg" width="297mm" height="210mm" viewBox="0 0 297 210"><text x="10" y="10">图1</text><path d="M 20 20 L 30 20" stroke="#808080"/></svg>',
      }),
    })
    const outcome = await run(invalid.spawner, dir)
    expect(outcome).toMatchObject({ ok: false, code: 'output_invalid' })
    if (!outcome.ok) {
      expect(outcome.error).toContain('svg-text-outlined')
      expect(outcome.error).toContain('svg-monochrome')
    }
  })

  it('reports invalid output paths, configuration, missing pipes, and spawn throws', async () => {
    const dir = await workDir()
    const happy = fakeSubprocess({ serve: standardServe() })
    const badPath = await run(happy.spawner, dir, { outputPath: join(dir, 'out.png') })
    expect(badPath).toMatchObject({ ok: false, code: 'render_failed' })
    if (!badPath.ok) expect(badPath.error).toContain('输出路径必须以 .svg 或 .pdf 结尾')

    const badConfig = await run(happy.spawner, dir, { config: { windowPaddingRatio: 2 } })
    expect(badConfig).toMatchObject({ ok: false, code: 'render_failed' })
    if (!badConfig.ok) expect(badConfig.error).toContain('windowPaddingRatio')

    const noPipes = fakeSubprocess({ omitPipes: true })
    const noPipeOutcome = await run(noPipes.spawner, dir)
    expect(noPipeOutcome).toMatchObject({ ok: false, code: 'render_failed' })
    if (!noPipeOutcome.ok) expect(noPipeOutcome.error).toContain('未提供可用 stdin/stdout 管道')

    const throwing = fakeSubprocess({ spawnThrows: true })
    const thrown = await run(throwing.spawner, dir)
    expect(thrown).toMatchObject({ ok: false, code: 'render_failed' })
    if (!thrown.ok) expect(thrown.error).toContain('OpenCADStudio 底图适配调用失败：spawn exploded')
  })

  it('reports malformed banners and non-JSON response lines', async () => {
    const dir = await workDir()
    const notJson = fakeSubprocess({ banner: 'not json' })
    const bannerOutcome = await run(notJson.spawner, dir)
    expect(bannerOutcome).toMatchObject({ ok: false, code: 'render_failed' })
    if (!bannerOutcome.ok) expect(bannerOutcome.error).toContain('就绪横幅不是 JSON：not json')

    const notReady = fakeSubprocess({ banner: JSON.stringify({ ok: true, ready: false }) })
    const readyOutcome = await run(notReady.spawner, dir)
    expect(readyOutcome).toMatchObject({ ok: false, code: 'render_failed' })
    if (!readyOutcome.ok) expect(readyOutcome.error).toContain('未返回就绪横幅')

    const garbage = fakeSubprocess({
      serve: (request, ctx) => {
        if (request['op'] === 'open') ctx.raw('garbage line')
      },
    })
    const garbageOutcome = await run(garbage.spawner, dir)
    expect(garbageOutcome).toMatchObject({ ok: false, code: 'render_failed' })
    if (!garbageOutcome.ok) expect(garbageOutcome.error).toContain('返回了非 JSON 行：garbage line')
  })

  it('handles stream end, timeout, and caller abort', async () => {
    const dir = await workDir()
    const endedQuiet = fakeSubprocess({
      serve: (request, ctx) => {
        if (request['op'] === 'open') ctx.end()
      },
    })
    const quietOutcome = await run(endedQuiet.spawner, dir)
    expect(quietOutcome).toMatchObject({ ok: false, code: 'render_failed' })
    if (!quietOutcome.ok) expect(quietOutcome.error).toBe('OpenCADStudio --serve 在打开源文件阶段意外结束')

    const endedLoud = fakeSubprocess({
      serve: (request, ctx) => {
        if (request['op'] === 'open') {
          ctx.stderr('plugin crashed')
          ctx.end()
        }
      },
    })
    const loudOutcome = await run(endedLoud.spawner, dir)
    expect(loudOutcome).toMatchObject({ ok: false, code: 'render_failed' })
    if (!loudOutcome.ok) expect(loudOutcome.error).toContain('意外结束：plugin crashed')

    const silent = fakeSubprocess({ banner: null })
    const timedOut = await run(silent.spawner, dir, {}, { executable: EXECUTABLE, renderTimeoutMs: 40 })
    expect(timedOut).toMatchObject({ ok: false, code: 'render_failed' })
    if (!timedOut.ok) expect(timedOut.error).toContain('超时')

    const controller = new AbortController()
    controller.abort()
    const preAborted = await run(fakeSubprocess().spawner, dir, { signal: controller.signal })
    expect(preAborted).toMatchObject({ ok: false, code: 'aborted' })
    if (!preAborted.ok) expect(preAborted.error).toContain('被调用方取消')

    const inFlight = new AbortController()
    const stalling = fakeSubprocess({
      serve: (request) => {
        if (request['op'] === 'open') setTimeout(() => { inFlight.abort() }, 20)
      },
    })
    const aborted = await run(stalling.spawner, dir, { signal: inFlight.signal })
    expect(aborted).toMatchObject({ ok: false, code: 'aborted' })
  })

  it('resolves the executable override and reports missing installs', async () => {
    expect(findOpenCadStudio(EXECUTABLE)).toBe(EXECUTABLE)
    expect(findOpenCadStudio('/definitely/missing/OpenCADStudio')).toBeUndefined()
    expect(() => findOpenCadStudio()).not.toThrow()
    vi.stubEnv('DSH_OPEN_CAD_STUDIO', EXECUTABLE)
    expect(findOpenCadStudio()).toBe(EXECUTABLE)
    expect(findOpenCadStudio('/definitely/missing/OpenCADStudio')).toBeUndefined()
    const dir = await workDir()
    const outcome = await run(
      fakeSubprocess().spawner,
      dir,
      {},
      { executable: '/definitely/missing/OpenCADStudio', renderTimeoutMs: 1_000 },
    )
    expect(outcome).toMatchObject({ ok: false, code: 'not_installed' })
    if (!outcome.ok) expect(outcome.error).toContain('未找到 OpenCADStudio 可执行文件')
  })
})

describe('CAD base drawing adapter runtime edge cases', () => {
  it('applies valid config overrides and tolerates blank lines, stdin errors, and rejecting cleanup', async () => {
    const dir = await workDir()
    const { spawner, requests } = fakeSubprocess({
      bannerPrefix: '\n',
      emitStdinError: true,
      serveDoneRejects: true,
      serve: standardServe(),
    })
    const outcome = await run(spawner, dir, {
      outputPath: join(dir, 'override.svg'),
      config: { windowPaddingRatio: 0.1 },
    })
    expect(outcome).toMatchObject({ ok: true, window: [0, 15, 120, 75] })
    expect(requests[2]).toMatchObject({ area: 'window', window: [0, 15, 120, 75] })
  })

  it('rejects non-object JSON banners and responses', async () => {
    const dir = await workDir()
    const arrayBanner = fakeSubprocess({ banner: '[]' })
    const bannerOutcome = await run(arrayBanner.spawner, dir)
    expect(bannerOutcome).toMatchObject({ ok: false, code: 'render_failed' })
    if (!bannerOutcome.ok) expect(bannerOutcome.error).toContain('就绪横幅不是 JSON：[]')

    const arrayResponse = fakeSubprocess({
      serve: (request, ctx) => {
        if (request['op'] === 'open') ctx.raw('[]')
      },
    })
    const responseOutcome = await run(arrayResponse.spawner, dir)
    expect(responseOutcome).toMatchObject({ ok: false, code: 'render_failed' })
    if (!responseOutcome.ok) expect(responseOutcome.error).toContain('返回了非 JSON 行：[]')
  })

  it('reports missing error text and malformed numeric fallbacks', async () => {
    const dir = await workDir()
    const dxfOpen = fakeSubprocess({ serve: standardServe({ openResponse: { ok: false } }) })
    const dxfOutcome = await run(dxfOpen.spawner, dir, { sourcePath: join(dir, 'source.dxf') })
    expect(dxfOutcome).toMatchObject({ ok: false, code: 'render_failed' })
    if (!dxfOutcome.ok) expect(dxfOutcome.error).toContain('未知错误')

    const retry = fakeSubprocess({
      serve: (request, ctx) => {
        if (request['op'] === 'open') {
          ctx.respond(request['path'] === join(dir, 'source.dwg') ? { ok: false, error: 'first' } : { ok: false })
        }
      },
    })
    const retryOutcome = await run(retry.spawner, dir)
    expect(retryOutcome).toMatchObject({ ok: false, code: 'render_failed' })
    if (!retryOutcome.ok) expect(retryOutcome.error).toContain('DXF 回退文件也无法打开：未知错误')

    const badType = fakeSubprocess({
      serve: standardServe({ auditResponse: { ok: true, document_id: 1, bounds: { min: ['x', 2], max: [3, 4] } } }),
    })
    const badTypeOutcome = await run(badType.spawner, dir)
    expect(badTypeOutcome).toMatchObject({ ok: false, code: 'render_failed' })
    if (!badTypeOutcome.ok) expect(badTypeOutcome.error).toContain('OpenCADStudio 审计失败（缺少有效的 bounds）：未知错误')

    const nonFinite = fakeSubprocess({
      serve: (request, ctx) => {
        if (request['op'] === 'open') { ctx.respond({ ok: true }); return }
        if (request['op'] === 'audit') {
          ctx.raw('{"ok":true,"document_id":1,"bounds":{"min":[1e999,2],"max":[3,4]}}')
        }
      },
    })
    const nonFiniteOutcome = await run(nonFinite.spawner, dir)
    expect(nonFiniteOutcome).toMatchObject({ ok: false, code: 'render_failed' })
    if (!nonFiniteOutcome.ok) expect(nonFiniteOutcome.error).toContain('OpenCADStudio 审计失败（缺少有效的 bounds）：未知错误')
  })

  it('skips malformed page size entries and accepts valid ones', async () => {
    const dir = await workDir()
    const { spawner } = fakeSubprocess({
      serve: standardServe({
        plotResponse: { ok: true, result: { pages: 1, page_sizes: [[297, 210], 'bad', [1, 2, 3], [100]] } },
      }),
    })
    const outcome = await run(spawner, dir)
    expect(outcome.ok).toBe(true)
    if (outcome.ok) expect(outcome.pageSizesMm).toEqual([[297, 210], [1, 2]])
  })

  it('reports stream ends during fallback open, audit, and plot', async () => {
    const dir = await workDir()
    const endAt = (stage: 'retry' | 'audit' | 'plot') => (request: Record<string, unknown>, ctx: ServeContext): void => {
      if (request['op'] === 'open') {
        if (stage === 'retry') {
          if (request['path'] !== join(dir, 'source.dwg')) { ctx.end(); return }
          ctx.respond({ ok: false, error: 'first error' })
          return
        }
        ctx.respond({ ok: true })
        return
      }
      if (request['op'] === 'audit') {
        if (stage === 'audit') { ctx.end(); return }
        ctx.respond({ ok: true, document_id: 1, bounds: BOUNDS })
        return
      }
      if (stage === 'plot') ctx.end()
    }
    const expected: Record<'retry' | 'audit' | 'plot', string> = {
      retry: '打开 DXF 回退文件阶段意外结束',
      audit: '审计绘图范围阶段意外结束',
      plot: '出图阶段意外结束',
    }
    for (const stage of ['retry', 'audit', 'plot'] as const) {
      const { spawner } = fakeSubprocess({ serve: endAt(stage) })
      const outcome = await run(spawner, dir, { outputPath: join(dir, `end-${stage}.svg`) })
      expect(outcome).toMatchObject({ ok: false, code: 'render_failed' })
      if (!outcome.ok) expect(outcome.error).toContain(expected[stage])
    }
  })

  it('classifies a write failure that lands after the deadline as a timeout', async () => {
    const dir = await workDir()
    const { spawner } = fakeSubprocess({ delayedWriteErrorMs: 20, serve: standardServe() })
    const outcome = await run(spawner, dir, {}, { executable: EXECUTABLE, renderTimeoutMs: 5 })
    expect(outcome).toMatchObject({ ok: false, code: 'render_failed' })
    if (!outcome.ok) expect(outcome.error).toBe('OpenCADStudio 底图适配超时')
  })

  it('handles a caller abort that lands while the serve process is starting', async () => {
    const dir = await workDir()
    const controller = new AbortController()
    const { spawner } = fakeSubprocess({
      onServeSpawn: () => { controller.abort() },
      serve: standardServe(),
    })
    const outcome = await run(spawner, dir, { signal: controller.signal })
    expect(outcome).toMatchObject({ ok: false, code: 'aborted' })
  })

  it('delivers a final banner line without a trailing newline before the stream ends', async () => {
    const dir = await workDir()
    const { spawner } = fakeSubprocess({ bannerNoNewline: JSON.stringify({ ok: true, ready: true, version: '2026.53' }) })
    const outcome = await run(spawner, dir)
    expect(outcome).toMatchObject({ ok: false, code: 'render_failed' })
    if (!outcome.ok) expect(outcome.error).toContain('意外结束')
  })
})


describe('CAD base drawing adapter runtime review fixes', () => {
  it('handles a rejected done promise when the handle exposes no pipes', async () => {
    const dir = await workDir()
    const { spawner } = fakeSubprocess({ omitPipes: true, serveDoneRejectsImmediately: true, serve: standardServe() })
    const outcome = await run(spawner, dir)
    expect(outcome).toMatchObject({ ok: false, code: 'render_failed' })
    if (!outcome.ok) expect(outcome.error).toContain('未提供可用 stdin/stdout 管道')
  })

  it('classifies an immediate serve.done rejection as a startup failure', async () => {
    const dir = await workDir()
    const { spawner, terminations } = fakeSubprocess({ serveDoneRejectsImmediately: true, serve: standardServe() })
    const outcome = await run(spawner, dir, {}, { executable: EXECUTABLE, renderTimeoutMs: 5_000 })
    expect(outcome).toMatchObject({ ok: false, code: 'render_failed' })
    if (!outcome.ok) expect(outcome.error).toContain('启动或运行失败：spawn exploded')
    expect(terminations.count).toBeGreaterThanOrEqual(1)
  })

  it('reports export timeout and caller abort instead of an export exit code', async () => {
    const dir = await workDir()
    const serve = standardServe({ openResponse: { ok: false, error: 'open failed' } })
    const timed = fakeSubprocess({ serve, export: () => ({ exitCode: null, hang: true }) })
    const timeoutOutcome = await run(timed.spawner, dir, {}, { executable: EXECUTABLE, renderTimeoutMs: 30 })
    expect(timeoutOutcome).toEqual({ ok: false, code: 'render_failed', error: 'OpenCADStudio 底图适配超时' })

    const controller = new AbortController()
    const aborted = fakeSubprocess({ serve, export: () => ({ exitCode: null, hang: true }) })
    setTimeout(() => { controller.abort() }, 15)
    const abortOutcome = await run(aborted.spawner, dir, { signal: controller.signal })
    expect(abortOutcome).toMatchObject({ ok: false, code: 'aborted' })
    if (!abortOutcome.ok) expect(abortOutcome.error).toContain('被调用方取消')
  })

  it('validates configuration before probing the executable', async () => {
    const dir = await workDir()
    const { spawner } = fakeSubprocess({ serve: standardServe() })
    const outcome = await run(spawner, dir, { config: { windowPaddingRatio: 0 } }, {
      executable: '/definitely/missing/OpenCADStudio',
      renderTimeoutMs: 1_000,
    })
    expect(outcome).toMatchObject({ ok: false, code: 'render_failed' })
    if (!outcome.ok) expect(outcome.error).toContain('windowPaddingRatio')
  })

  it('normalizes non-integer pages and non-positive page sizes from the plot response', async () => {
    const dir = await workDir()
    const base = standardServe()
    const { spawner } = fakeSubprocess({
      serve: (request, ctx) => {
        if (request['protocol'] === 1 && request['op'] === 'plot') {
          writeFileSync(String(request['path']), OUTLINED_SVG)
          ctx.raw('{"ok":true,"result":{"pages":1e999,"page_sizes":[[297,210],[-1,2],[0,0],"x"]}}')
          return
        }
        base(request, ctx)
      },
    })
    const outcome = await run(spawner, dir)
    expect(outcome).toMatchObject({ ok: true, pages: 0, pageSizesMm: [[297, 210]] })
  })

  it('never validates a stale pre-existing target and cleans up staging files', async () => {
    const dir = await workDir()
    const target = join(dir, 'out.svg')
    writeFileSync(target, 'OLD')
    const { spawner, terminations } = fakeSubprocess({
      serve: standardServe({ outputContent: '<svg xmlns="http://www.w3.org/2000/svg" width="297mm" height="210mm" viewBox="0 0 297 210"><text x="10" y="10">旧</text></svg>' }),
    })
    const outcome = await run(spawner, dir)
    expect(outcome).toMatchObject({ ok: false, code: 'output_invalid' })
    expect(readFileSync(target, 'utf8')).toBe('OLD')
    expect(readdirSync(dir).filter(name => name.includes('.tmp'))).toEqual([])
    expect(terminations.count).toBeGreaterThanOrEqual(1)
  })

  it('rejects SVG outputs over the size cap before reading them', async () => {
    const dir = await workDir()
    const base = standardServe()
    const { spawner } = fakeSubprocess({
      serve: (request, ctx) => {
        if (request['protocol'] === 1 && request['op'] === 'plot') {
          const path = String(request['path'])
          writeFileSync(path, '')
          truncateSync(path, MAX_PLOT_SVG_BYTES + 1)
          ctx.respond({ ok: true, result: { path, pages: 1, page_sizes: [[297, 210]] } })
          return
        }
        base(request, ctx)
      },
    })
    const outcome = await run(spawner, dir)
    expect(outcome).toMatchObject({ ok: false, code: 'output_invalid' })
    if (!outcome.ok) expect(outcome.error).toContain('SVG 超过大小上限')
  })

  it('drops a partial line at timeout and ends on an oversized unterminated line', async () => {
    const dir = await workDir()
    const base = standardServe()
    const partial = fakeSubprocess({
      serve: (request, ctx) => {
        if (request['op'] === 'open') {
          ctx.write('{"ok":')
          return
        }
        base(request, ctx)
      },
    })
    const timedOut = await run(partial.spawner, dir, {}, { executable: EXECUTABLE, renderTimeoutMs: 30 })
    expect(timedOut).toMatchObject({ ok: false, code: 'render_failed' })
    if (!timedOut.ok) {
      expect(timedOut.error).toContain('超时')
      expect(timedOut.error).not.toContain('非 JSON')
    }

    const huge = fakeSubprocess({
      serve: (request, ctx) => {
        if (request['op'] === 'open') {
          ctx.write('x'.repeat(MAX_PLOT_RESPONSE_BYTES + 1))
          ctx.end()
          return
        }
        base(request, ctx)
      },
    })
    const overflow = await run(huge.spawner, dir)
    expect(overflow).toMatchObject({ ok: false, code: 'render_failed' })
    if (!overflow.ok) expect(overflow.error).toContain('意外结束')
  })

  it('reports output directory creation failures', async () => {
    const dir = await workDir()
    writeFileSync(join(dir, 'blocker'), 'x')
    const { spawner } = fakeSubprocess({ serve: standardServe() })
    const outcome = await run(spawner, dir, { outputPath: join(dir, 'blocker', 'out.svg') })
    expect(outcome).toMatchObject({ ok: false, code: 'render_failed' })
    if (!outcome.ok) expect(outcome.error).toContain('输出目录不可用')
  })
})
