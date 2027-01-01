import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import type { SubprocessHandle, SubprocessOutcome, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { findOpenCadStudio, renderOcsDrawingSvg } from '../src/figure/cad-base-drawing-adapter-runtime.ts'
import type { OcsDrawingRenderOptions, OcsDrawingRenderOutcome } from '../src/figure/cad-base-drawing-adapter-runtime.ts'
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
  end(): void
}

type FakeBehaviour = {
  banner?: Record<string, unknown> | string
  serve?: (request: Record<string, unknown>, ctx: ServeContext) => void
  exportExit?: number
}

function fakeSubprocess(behaviour: FakeBehaviour = {}): {
  spawner: SubprocessSpawner
  requests: Record<string, unknown>[]
} {
  const requests: Record<string, unknown>[] = []
  const spawner: SubprocessSpawner = {
    spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
      if (spec.argv.includes('--export')) {
        if (behaviour.exportExit === undefined || behaviour.exportExit === 0) writeFileSync(spec.argv[3] as string, 'DXF')
        return {
          stdin: undefined,
          stdout: undefined,
          stderr: undefined,
          control: undefined,
          collected: { stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) } },
          done: Promise.resolve({ exitCode: behaviour.exportExit ?? 0, signal: null }),
          terminate() {},
          waitForExit: () => Promise.resolve(true),
        }
      }
      const stdout = new PassThrough()
      const stdin = new PassThrough()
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
          if (!ended) stdout.write(`${JSON.stringify(value)}\n`)
        },
        end() { close({ exitCode: 0, signal: null }) },
      }
      let buffer = ''
      stdin.on('data', (chunk: Buffer) => {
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
      if (behaviour.banner === undefined) {
        ctx.respond({ ok: true, ready: true, version: '2026.53' })
      } else if (typeof behaviour.banner === 'string') {
        if (!ended) stdout.write(behaviour.banner)
      } else {
        ctx.respond(behaviour.banner)
      }
      spec.signal?.addEventListener('abort', () => { close({ exitCode: null, signal: 'SIGTERM' }) }, { once: true })
      return {
        stdin,
        stdout,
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
  newResponse?: unknown
  entitiesResponse?: unknown
  saveResponse?: unknown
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
      if (options.saveResponse === undefined || (options.saveResponse as { ok?: boolean }).ok === true) {
        writeFileSync(staging, '0\nSECTION\n')
      }
      ctx.respond(options.saveResponse ?? { ok: true, result: { saved: staging } })
      return
    }
    if (request['protocol'] === 1 && request['op'] === 'plot') {
      const path = String(request['path'])
      if (options.writeOutput !== false) writeFileSync(path, options.outputContent ?? LAYERED_SVG)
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
})
