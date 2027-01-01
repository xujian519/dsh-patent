import { existsSync, readFileSync, readdirSync, truncateSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough, Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import type { SubprocessHandle, SubprocessOutcome, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { findOpenCadStudio, renderOcsDrawingSvg } from '../src/figure/cad-base-drawing-adapter-runtime.ts'
import type { OcsDrawingRenderOptions, OcsDrawingRenderOutcome } from '../src/figure/cad-base-drawing-adapter-runtime.ts'
import { MAX_PLOT_SVG_BYTES } from '../src/figure/cad-base-drawing-adapter.ts'
import type { OcsDrawingEntity } from '../src/figure/ocs-drawing-port.ts'
import type { SubprocessSpawner } from '../src/figure/subprocess-render.ts'

/** 草稿附图 OCS 绘制运行时：假子进程驱动 --serve 协议、错误分类、后置校验与后处理。 */

const EXECUTABLE = fileURLToPath(import.meta.url)
const BOUNDS = { min: [0, 0, 0], max: [60, 30, 0] }
const OPTIONS: OcsDrawingRenderOptions = { executable: EXECUTABLE, renderTimeoutMs: 5_000 }

const GOLDEN_ENTITIES: OcsDrawingEntity[] = [
  { type: 'polyline', role: 'ink', points: [[0, 0], [60, 0], [60, 30], [0, 30]], closed: true },
  { type: 'line', role: 'leader', from: [10, 10], to: [30, 10] },
  { type: 'text', role: 'numeral', text: '1', at: [32, 9], heightMm: 3.5 },
]

const LAYERED_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="297mm" height="210mm" viewBox="0 0 297 210">',
  '<rect x="0" y="0" width="297" height="210" fill="#ffffff"/>',
  '<g data-layer="DSH-INK"><path d="M 20 20 L 60 20 L 60 40 Z" fill="none" stroke="#000000" stroke-width="0.5"/></g>',
  '<g data-layer="DSH-LEADER"><path d="M 20 80 L 60 80" fill="none" stroke="#000000" stroke-width="0.25"/></g>',
  '<g data-layer="DSH-NUMERAL"><path d="M 150 90 L 152 90 L 151 92 Z" fill="#000000"/></g>',
  '</svg>',
].join('')

type ServeContext = {
  respond(value: unknown): void
  raw(text: string): void
  end(): void
}

type FakeBehaviour = {
  banner?: Record<string, unknown> | string | null
  serve?: (request: Record<string, unknown>, ctx: ServeContext) => void
  exportExit?: number
  exportHang?: boolean
  exportWrite?: boolean
  omitPipes?: boolean
  endBeforeBanner?: boolean
  spawnThrows?: boolean
  delayedWriteErrorMs?: number
}

function fakeSubprocess(behaviour: FakeBehaviour = {}): {
  spawner: SubprocessSpawner
  requests: Record<string, unknown>[]
} {
  const requests: Record<string, unknown>[] = []
  const spawner: SubprocessSpawner = {
    spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
      if (behaviour.spawnThrows === true) throw new Error('spawn exploded')
      if (spec.argv.includes('--export')) {
        if (behaviour.exportWrite !== false) writeFileSync(spec.argv[3] as string, 'DXF')
        const done = behaviour.exportHang === true
          ? new Promise<SubprocessOutcome>((resolve) => {
            const finish = (): void => { resolve({ exitCode: null, signal: 'SIGTERM' }) }
            if (spec.signal?.aborted === true) finish()
            else spec.signal?.addEventListener('abort', finish, { once: true })
          })
          : Promise.resolve({ exitCode: behaviour.exportExit ?? 0, signal: null })
        return {
          stdin: undefined,
          stdout: undefined,
          stderr: undefined,
          control: undefined,
          collected: { stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) } },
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
      let ended = false
      let settle: (outcome: SubprocessOutcome) => void = () => undefined
      const done = new Promise<SubprocessOutcome>((resolve) => { settle = resolve })
      const close = (outcome: SubprocessOutcome): void => {
        if (ended) return
        ended = true
        stdout.end()
        settle(outcome)
      }
      const ctx: ServeContext = {
        respond(value) {
          ctx.raw(JSON.stringify(value))
        },
        raw(text) {
          if (!ended) stdout.write(`${text}\n`)
        },
        end() { close({ exitCode: 0, signal: null }) },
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
      if (behaviour.endBeforeBanner === true) {
        ctx.end()
      } else if (behaviour.banner === undefined) {
        ctx.respond({ ok: true, ready: true, version: '2026.53' })
      } else if (behaviour.banner === null) {
        // 静默会话：不发送就绪横幅，等待调用方期限或取消。
      } else if (typeof behaviour.banner === 'string') {
        if (!ended) stdout.write(behaviour.banner)
      } else {
        ctx.respond(behaviour.banner)
      }
      spec.signal?.addEventListener('abort', () => { close({ exitCode: null, signal: 'SIGTERM' }) }, { once: true })
      return {
        stdin: behaviour.omitPipes === true ? undefined : stdin,
        stdout: behaviour.omitPipes === true ? undefined : stdout,
        stderr: undefined,
        control: undefined,
        collected: { stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) } },
        done,
        terminate() { close({ exitCode: 0, signal: null }) },
        waitForExit: () => Promise.resolve(true),
      }
    },
  }
  return { spawner, requests }
}

type StandardOptions = {
  writeOutput?: boolean
  outputContent?: string
  outputTruncateBytes?: number
  newResponse?: unknown
  entitiesResponse?: unknown
  saveResponse?: unknown
  saveWrites?: boolean
  saveContent?: string
  auditResponse?: unknown
  plotResponse?: unknown
  openResponse?: unknown
}

function standardServe(options: StandardOptions = {}): (request: Record<string, unknown>, ctx: ServeContext) => void {
  return (request, ctx) => {
    if (request['protocol'] === 1 && request['op'] === 'new') {
      ctx.respond(options.newResponse ?? { ok: true, result: {}, state: { document_id: 7 } })
      return
    }
    if (request['op'] === 'open') {
      ctx.respond(options.openResponse ?? { ok: true, total: 2 })
      return
    }
    if (request['op'] === 'audit') {
      ctx.respond(options.auditResponse ?? { ok: true, document_id: 7, bounds: BOUNDS })
      return
    }
    if (request['protocol'] === 1 && request['op'] === 'entities_create') {
      ctx.respond(options.entitiesResponse ?? { ok: true, result: { created: 3, handles: ['1', '2', '3'] } })
      return
    }
    if (request['protocol'] === 1 && request['op'] === 'save') {
      const staging = String(request['path'])
      if (options.saveWrites !== false && (options.saveResponse === undefined || (options.saveResponse as { ok?: boolean }).ok === true)) {
        writeFileSync(staging, options.saveContent ?? '0\nSECTION\n')
      }
      ctx.respond(options.saveResponse ?? { ok: true, result: { saved: staging } })
      return
    }
    if (request['protocol'] === 1 && request['op'] === 'plot') {
      const path = String(request['path'])
      if (options.writeOutput !== false) {
        writeFileSync(path, options.outputContent ?? LAYERED_SVG)
        if (options.outputTruncateBytes !== undefined) truncateSync(path, options.outputTruncateBytes)
      }
      ctx.respond(options.plotResponse ?? { ok: true, result: { path, pages: 1, page_sizes: [[297, 210]] } })
      return
    }
    ctx.respond({ ok: false, error: 'unexpected request' })
  }
}

let tempDirs: string[] = []

afterEach(async () => {
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true })
  tempDirs = []
})

async function workDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'ocs-drawing-'))
  tempDirs.push(dir)
  return dir
}

async function run(
  spawner: SubprocessSpawner,
  dir: string,
  overrides: Partial<Parameters<typeof renderOcsDrawingSvg>[1]> = {},
  options: OcsDrawingRenderOptions = OPTIONS,
): Promise<OcsDrawingRenderOutcome> {
  return renderOcsDrawingSvg(spawner, {
    entities: GOLDEN_ENTITIES,
    svgPath: join(dir, 'out', 'fig.svg'),
    dxfPath: join(dir, 'out', 'fig.dxf'),
    ...overrides,
  }, options)
}

describe('ocs drawing adapter runtime', () => {
  it('draws the golden entities on DSH layers, saves the DXF, and plots a checked SVG', async () => {
    const dir = await workDir()
    const { spawner, requests } = fakeSubprocess({ serve: standardServe() })
    const outcome = await run(spawner, dir)
    expect(outcome).toMatchObject({ ok: true, serverVersion: '2026.53', pages: 1, usedDxfFallback: false })
    if (!outcome.ok) return
    expect(outcome.layers).toEqual(['DSH-INK', 'DSH-LEADER', 'DSH-NUMERAL'])
    expect(outcome.checks.every(check => check.ok)).toBe(true)
    expect(outcome.checks.map(check => check.name)).toContain('svg-role-layers')
    expect(existsSync(join(dir, 'out', 'fig.svg'))).toBe(true)
    expect(existsSync(join(dir, 'out', 'fig.dxf'))).toBe(true)
    expect(outcome.svgPath).toBe(join(dir, 'out', 'fig.svg'))
    expect(outcome.dxfPath).toBe(join(dir, 'out', 'fig.dxf'))

    const ops = requests.map(request => request['op'])
    expect(ops).toEqual(['new', 'entities_create', 'save', 'audit', 'plot'])
    const created = requests[1] as { document_id: number; entities: { layer: string }[] }
    expect(created.document_id).toBe(7)
    expect(created.entities.map(entity => entity.layer)).toEqual(['DSH-INK', 'DSH-LEADER', 'DSH-NUMERAL'])
    const plot = requests[4] as { layer_attributes: boolean; text_as_outlines: boolean; orientation: string }
    expect(plot.layer_attributes).toBe(true)
    expect(plot.text_as_outlines).toBe(true)
    expect(plot.orientation).toBe('portrait')
    expect(readdirSync(join(dir, 'out')).filter(name => name.startsWith('.'))).toEqual([])
  })

  it('rejects a version mismatch against the pinned Open CAD Studio version', async () => {
    const dir = await workDir()
    const { spawner } = fakeSubprocess({
      banner: { ok: true, ready: true, version: '2025.10' },
      serve: standardServe(),
    })
    const outcome = await run(spawner, dir)
    expect(outcome).toMatchObject({ ok: false, code: 'version_mismatch' })
    if (outcome.ok) return
    expect(outcome.error).toContain('2025.10')
    expect(outcome.error).toContain('2026.53')
  })

  it('rejects malformed entities, bad paths, and a missing executable before spawning', async () => {
    const dir = await workDir()
    const { spawner, requests } = fakeSubprocess({ serve: standardServe() })
    expect(await run(spawner, dir, { entities: [] })).toMatchObject({ ok: false, code: 'invalid_drawing' })
    expect(await run(spawner, dir, { svgPath: join(dir, 'out.svg.pdf') })).toMatchObject({ ok: false, code: 'render_failed' })
    expect(await run(spawner, dir, { dxfPath: join(dir, 'out.svg') })).toMatchObject({ ok: false, code: 'render_failed' })
    const exploding = Object.defineProperty({ type: 'line', role: 'ink' }, 'role', {
      get() {
        throw new Error('entity boom')
      },
    }) as OcsDrawingEntity
    await expect(run(spawner, dir, { entities: [exploding] })).rejects.toThrow('entity boom')
    expect(requests).toEqual([])
    const missing = await run(spawner, dir, {}, { executable: '/definitely/missing/OpenCADStudio' })
    expect(missing).toMatchObject({ ok: false, code: 'not_installed' })
    expect(findOpenCadStudio(EXECUTABLE)).toBe(EXECUTABLE)
  })

  it('reports aborted callers as aborted', async () => {
    const dir = await workDir()
    const { spawner } = fakeSubprocess({ serve: standardServe() })
    const controller = new AbortController()
    controller.abort()
    const outcome = await run(spawner, dir, { signal: controller.signal })
    expect(outcome).toMatchObject({ ok: false, code: 'aborted' })
  })

  it('classifies protocol failures from the serve session', async () => {
    const dir = await workDir()
    const cases: { name: string; options: StandardOptions; expect: string }[] = [
      { name: 'new', options: { newResponse: { ok: false, error: 'new failed' } }, expect: '新建文档失败' },
      { name: 'entities', options: { entitiesResponse: { ok: false, error: 'entity rejected' } }, expect: '绘制失败' },
      { name: 'save', options: { saveResponse: { ok: false, error: 'save failed' } }, expect: '保存 DXF 失败' },
      { name: 'plot', options: { plotResponse: { ok: false, error: 'plot failed' } }, expect: 'plot 失败' },
    ]
    for (const entry of cases) {
      const { spawner } = fakeSubprocess({ serve: standardServe(entry.options) })
      const outcome = await run(spawner, dir)
      expect(outcome, entry.name).toMatchObject({ ok: false, code: 'render_failed' })
      if (!outcome.ok) expect(outcome.error, entry.name).toContain(entry.expect)
    }
  })

  it('rejects SVG output that loses a DSH role layer or keeps text', async () => {
    const dir = await workDir()
    const missingLayer = LAYERED_SVG.replace('<g data-layer="DSH-NUMERAL">', '<g data-layer="OTHER">')
    const bad = await run(fakeSubprocess({ serve: standardServe({ outputContent: missingLayer }) }).spawner, dir)
    expect(bad).toMatchObject({ ok: false, code: 'output_invalid' })
    if (!bad.ok) expect(bad.error).toContain('DSH-NUMERAL')
    const withText = LAYERED_SVG.replace('</svg>', '<text x="100" y="100">1</text></svg>')
    const textOutcome = await run(fakeSubprocess({ serve: standardServe({ outputContent: withText }) }).spawner, dir)
    expect(textOutcome).toMatchObject({ ok: false, code: 'output_invalid' })
    const noOutput = await run(fakeSubprocess({ serve: standardServe({ writeOutput: false }) }).spawner, dir)
    expect(noOutput).toMatchObject({ ok: false, code: 'render_failed' })
  })

  it('opens a customer base drawing and draws over it without touching the base file', async () => {
    const dir = await workDir()
    const base = join(dir, 'base.dwg')
    writeFileSync(base, 'BASE-DWG-BYTES')
    const { spawner, requests } = fakeSubprocess({ serve: standardServe() })
    const outcome = await run(spawner, dir, { baseDrawingPath: base })
    expect(outcome).toMatchObject({ ok: true, usedDxfFallback: false })
    if (!outcome.ok) return
    expect(readFileSync(base, 'utf8')).toBe('BASE-DWG-BYTES')
    expect(requests[0]).toMatchObject({ op: 'open', path: base })
    expect(requests[1]).toMatchObject({ op: 'audit' })
    expect(requests[2]).toMatchObject({ op: 'entities_create', document_id: 7 })
  })

  it('classifies non-DWG base opening failures and reports fallback for DWG bases', async () => {
    const dir = await workDir()
    const dxfBase = join(dir, 'base.dxf')
    writeFileSync(dxfBase, 'DXF')
    const failed = await run(
      fakeSubprocess({ serve: standardServe({ openResponse: { ok: false, error: 'parse error' } }) }).spawner,
      dir,
      { baseDrawingPath: dxfBase },
    )
    expect(failed).toMatchObject({ ok: false, code: 'render_failed' })
    if (!failed.ok) expect(failed.error).toContain('无法打开')

    const dwgBase = join(dir, 'base.dwg')
    writeFileSync(dwgBase, 'DWG')
    const { spawner, requests } = fakeSubprocess({
      serve: (request, ctx) => {
        if (request['op'] === 'open' && String(request['path']).endsWith('.dwg')) {
          ctx.respond({ ok: false, error: 'unsupported object' })
          return
        }
        standardServe()(request, ctx)
      },
    })
    const recovered = await run(spawner, dir, { baseDrawingPath: dwgBase })
    expect(recovered).toMatchObject({ ok: true, usedDxfFallback: true })
    expect(requests.some(request => request['op'] === 'open' && String(request['path']).endsWith('base.dxf'))).toBe(true)
  })

  it('reads error text and document id from every response shape the protocol allows', async () => {
    const dir = await workDir()
    const errorCases: Array<{ newResponse: unknown; expected: string }> = [
      { newResponse: { ok: false, error: '' }, expected: 'OpenCADStudio 新建文档失败：未知错误' },
      { newResponse: { ok: false, error: 5, result: 'x' }, expected: 'OpenCADStudio 新建文档失败：未知错误' },
      { newResponse: { ok: false, result: { error: 5 } }, expected: 'OpenCADStudio 新建文档失败：未知错误' },
      { newResponse: { ok: false, result: { error: '' } }, expected: 'OpenCADStudio 新建文档失败：未知错误' },
      { newResponse: { ok: false, result: { error: 'nested error' } }, expected: 'OpenCADStudio 新建文档失败：nested error' },
    ]
    for (const entry of errorCases) {
      const outcome = await run(fakeSubprocess({ serve: standardServe({ newResponse: entry.newResponse }) }).spawner, dir)
      expect(outcome).toMatchObject({ ok: false, code: 'render_failed' })
      if (!outcome.ok) expect(outcome.error).toBe(entry.expected)
    }

    const idCases: Array<{ newResponse: unknown; documentId: number }> = [
      { newResponse: { ok: true, state: 'x', result: { document_id: 8 } }, documentId: 8 },
      { newResponse: { ok: true, state: { document_id: '7' }, result: { document_id: 9 } }, documentId: 9 },
      { newResponse: { ok: true, state: { document_id: 1.5 }, result: { document_id: 10 } }, documentId: 10 },
      { newResponse: { ok: true, result: 'x', document_id: 11 }, documentId: 11 },
      { newResponse: { ok: true, result: { document_id: '3' }, document_id: 12 }, documentId: 12 },
      { newResponse: { ok: true, result: { document_id: 2.5 }, document_id: 13 }, documentId: 13 },
      { newResponse: { ok: true, document_id: 14 }, documentId: 14 },
    ]
    for (const entry of idCases) {
      const { spawner, requests } = fakeSubprocess({ serve: standardServe({ newResponse: entry.newResponse }) })
      const outcome = await run(spawner, dir)
      expect(outcome.ok).toBe(true)
      const created = requests.find(request => request['op'] === 'entities_create') as { document_id?: number } | undefined
      expect(created?.document_id).toBe(entry.documentId)
    }
    const missingIds: unknown[] = [
      { ok: true },
      { ok: true, document_id: 'x' },
      { ok: true, document_id: 1.5 },
      { ok: true, state: { document_id: 0 }, result: { document_id: 0 }, document_id: 0 },
    ]
    for (const newResponse of missingIds) {
      const outcome = await run(fakeSubprocess({ serve: standardServe({ newResponse }) }).spawner, dir)
      expect(outcome).toMatchObject({ ok: false, code: 'render_failed' })
      if (!outcome.ok) expect(outcome.error).toContain('未返回 document_id')
    }
  })

  it('classifies protocol failures at every request stage', async () => {
    const dir = await workDir()
    const baseDxf = join(dir, 'base.dxf')
    writeFileSync(baseDxf, 'DXF')
    for (const [stage, targetOp] of [
      ['new', 'new'],
      ['open', 'open'],
      ['entities', 'entities_create'],
      ['save', 'save'],
      ['audit', 'audit'],
      ['plot', 'plot'],
    ] as const) {
      let audits = 0
      const { spawner } = fakeSubprocess({
        serve: (request, ctx) => {
          const op = request['op']
          if (op === 'audit') {
            audits += 1
            if (stage === 'audit' && audits === 1) {
              ctx.raw('garbage')
              return
            }
          }
          if (op === targetOp) {
            ctx.raw('garbage')
            return
          }
          standardServe()(request, ctx)
        },
      })
      const outcome = await run(spawner, dir, stage === 'open' ? { baseDrawingPath: baseDxf } : {})
      expect(outcome, stage).toMatchObject({ ok: false, code: 'render_failed' })
      if (!outcome.ok) expect(outcome.error, stage).toContain('返回了非 JSON 行')
    }

    const baseAuditGarbage = fakeSubprocess({
      serve: (request, ctx) => {
        if (request['op'] === 'audit') {
          ctx.raw('garbage')
          return
        }
        standardServe()(request, ctx)
      },
    })
    const baseAuditOutcome = await run(baseAuditGarbage.spawner, dir, { baseDrawingPath: baseDxf })
    expect(baseAuditOutcome).toMatchObject({ ok: false, code: 'render_failed' })
    if (!baseAuditOutcome.ok) expect(baseAuditOutcome.error).toContain('返回了非 JSON 行')

    for (const stage of ['baseAudit', 'audit'] as const) {
      const { spawner } = fakeSubprocess({
        serve: (request, ctx) => {
          if (request['op'] === 'audit') {
            ctx.respond({ ok: true, bounds: BOUNDS })
            return
          }
          standardServe()(request, ctx)
        },
      })
      const outcome = await run(spawner, dir, stage === 'baseAudit' ? { baseDrawingPath: baseDxf } : {})
      expect(outcome, stage).toMatchObject({ ok: false, code: 'render_failed' })
      if (!outcome.ok) expect(outcome.error, stage).toContain('审计失败')
    }
  })

  it('reports DXF fallback export failures, retry failures, and degenerate bounds', async () => {
    const dir = await workDir()
    const dwgBase = join(dir, 'base.dwg')
    writeFileSync(dwgBase, 'DWG')
    const openFails = standardServe({ openResponse: { ok: false, error: 'dwg bad' } })

    const exitFailure = await run(
      fakeSubprocess({ serve: openFails, exportExit: 1 }).spawner,
      dir,
      { baseDrawingPath: dwgBase },
    )
    expect(exitFailure).toMatchObject({ ok: false, code: 'render_failed' })
    if (!exitFailure.ok) expect(exitFailure.error).toContain('DXF 回退导出也失败')

    const timed = await run(
      fakeSubprocess({ serve: openFails, exportHang: true }).spawner,
      dir,
      { baseDrawingPath: dwgBase },
      { executable: EXECUTABLE, renderTimeoutMs: 30 },
    )
    expect(timed).toEqual({ ok: false, code: 'render_failed', error: 'OpenCADStudio 草稿绘制超时' })

    const controller = new AbortController()
    const aborting = fakeSubprocess({ serve: openFails, exportHang: true })
    setTimeout(() => { controller.abort() }, 15)
    const aborted = await run(aborting.spawner, dir, { baseDrawingPath: dwgBase, signal: controller.signal })
    expect(aborted).toMatchObject({ ok: false, code: 'aborted' })
    if (!aborted.ok) expect(aborted.error).toContain('被调用方取消')

    const retryGarbage = await run(
      fakeSubprocess({
        serve: (request, ctx) => {
          if (request['op'] === 'open' && String(request['path']).endsWith('.dwg')) {
            ctx.respond({ ok: false, error: 'dwg bad' })
            return
          }
          if (request['op'] === 'open') {
            ctx.raw('garbage')
            return
          }
          standardServe()(request, ctx)
        },
      }).spawner,
      dir,
      { baseDrawingPath: dwgBase },
    )
    expect(retryGarbage).toMatchObject({ ok: false, code: 'render_failed' })
    if (!retryGarbage.ok) expect(retryGarbage.error).toContain('返回了非 JSON 行')

    const retryRejected = await run(
      fakeSubprocess({
        serve: (request, ctx) => {
          if (request['op'] === 'open' && String(request['path']).endsWith('.dwg')) {
            ctx.respond({ ok: false, error: 'dwg bad' })
            return
          }
          if (request['op'] === 'open') {
            ctx.respond({ ok: false, error: 'bad dxf' })
            return
          }
          standardServe()(request, ctx)
        },
      }).spawner,
      dir,
      { baseDrawingPath: dwgBase },
    )
    expect(retryRejected).toMatchObject({ ok: false, code: 'render_failed' })
    if (!retryRejected.ok) expect(retryRejected.error).toContain('DXF 回退文件也无法打开：bad dxf')

    const degenerate = await run(
      fakeSubprocess({
        serve: standardServe({
          auditResponse: { ok: true, document_id: 7, bounds: { min: [0, 0, 0], max: [0, 0, 0] } },
        }),
      }).spawner,
      dir,
    )
    expect(degenerate).toMatchObject({ ok: false, code: 'render_failed' })
    if (!degenerate.ok) expect(degenerate.error).toMatch(/xMax > xMin|范围/)
  })

  it('reports output, configuration, directory, spawn, and timeout failures', async () => {
    const dir = await workDir()
    const emptySvg = await run(fakeSubprocess({ serve: standardServe({ outputContent: '' }) }).spawner, dir)
    expect(emptySvg).toMatchObject({ ok: false, code: 'render_failed' })
    if (!emptySvg.ok) expect(emptySvg.error).toContain('输出文件为空')

    const oversized = await run(
      fakeSubprocess({ serve: standardServe({ outputTruncateBytes: MAX_PLOT_SVG_BYTES + 1 }) }).spawner,
      dir,
    )
    expect(oversized).toMatchObject({ ok: false, code: 'output_invalid' })
    if (!oversized.ok) expect(oversized.error).toContain('SVG 超过大小上限')

    const missingDxf = await run(fakeSubprocess({ serve: standardServe({ saveWrites: false }) }).spawner, dir)
    expect(missingDxf).toMatchObject({ ok: false, code: 'render_failed' })
    if (!missingDxf.ok) expect(missingDxf.error).toContain('未生成中间 DXF')

    const emptyDxf = await run(fakeSubprocess({ serve: standardServe({ saveContent: '' }) }).spawner, dir)
    expect(emptyDxf).toMatchObject({ ok: false, code: 'render_failed' })
    if (!emptyDxf.ok) expect(emptyDxf.error).toContain('中间 DXF 为空')

    const badConfig = await run(
      fakeSubprocess({ serve: standardServe() }).spawner,
      dir,
      { config: { windowPaddingRatio: 0 } },
    )
    expect(badConfig).toMatchObject({ ok: false, code: 'render_failed' })
    if (!badConfig.ok) expect(badConfig.error).toContain('windowPaddingRatio')

    writeFileSync(join(dir, 'blocker'), 'x')
    const badDir = await run(fakeSubprocess({ serve: standardServe() }).spawner, dir, {
      svgPath: join(dir, 'blocker', 'fig.svg'),
      dxfPath: join(dir, 'blocker', 'fig.dxf'),
    })
    expect(badDir).toMatchObject({ ok: false, code: 'render_failed' })
    if (!badDir.ok) expect(badDir.error).toContain('草稿出图输出目录不可用')

    const spawnThrown = await run(fakeSubprocess({ spawnThrows: true }).spawner, dir)
    expect(spawnThrown).toMatchObject({ ok: false, code: 'render_failed' })
    if (!spawnThrown.ok) expect(spawnThrown.error).toContain('spawn exploded')

    const delayedWrite = await run(
      fakeSubprocess({ delayedWriteErrorMs: 20, serve: standardServe() }).spawner,
      dir,
      {},
      { executable: EXECUTABLE, renderTimeoutMs: 5 },
    )
    expect(delayedWrite).toMatchObject({ ok: false, code: 'render_failed' })
    if (!delayedWrite.ok) expect(delayedWrite.error).toBe('OpenCADStudio 草稿绘制超时')
  })

  it('classifies malformed banners, missing pipes, and ended sessions', async () => {
    const dir = await workDir()
    const noPipes = await run(fakeSubprocess({ omitPipes: true }).spawner, dir)
    expect(noPipes).toMatchObject({ ok: false, code: 'render_failed' })
    if (!noPipes.ok) expect(noPipes.error).toContain('未提供可用 stdin/stdout 管道')

    const ended = await run(fakeSubprocess({ endBeforeBanner: true }).spawner, dir)
    expect(ended).toMatchObject({ ok: false, code: 'render_failed' })
    if (!ended.ok) expect(ended.error).toContain('等待就绪横幅时意外结束')

    const notJson = await run(fakeSubprocess({ banner: 'not json\n' }).spawner, dir)
    expect(notJson).toMatchObject({ ok: false, code: 'render_failed' })
    if (!notJson.ok) expect(notJson.error).toContain('就绪横幅不是 JSON')

    const notReady = await run(fakeSubprocess({ banner: { ok: true, ready: false } }).spawner, dir)
    expect(notReady).toMatchObject({ ok: false, code: 'render_failed' })
    if (!notReady.ok) expect(notReady.error).toContain('未返回就绪横幅')

    const defaultTimeout = await run(
      fakeSubprocess({ serve: standardServe() }).spawner,
      dir,
      { svgPath: join(dir, 'default', 'fig.svg'), dxfPath: join(dir, 'default', 'fig.dxf') },
      { executable: EXECUTABLE },
    )
    expect(defaultTimeout).toMatchObject({ ok: true })
  })
})
