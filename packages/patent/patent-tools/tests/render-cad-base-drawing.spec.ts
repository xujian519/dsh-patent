import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SubprocessHandle, SubprocessOutcome, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import type { SubprocessSpawner } from '../src/figure/subprocess-render.ts'
import { createRenderCadBaseDrawingTool } from '../src/tool/render-cad-base-drawing.ts'
import type { RenderCadBaseDrawingDeps, RenderCadBaseDrawingOutput } from '../src/tool/render-cad-base-drawing.ts'

const EXECUTABLE = fileURLToPath(import.meta.url)
const BOUNDS = { min: [10, 20, 0], max: [110, 70, 0] }
const OUTLINED_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="297mm" height="210mm" viewBox="0 0 297 210">',
  '<rect x="0" y="0" width="297" height="210" fill="#ffffff"/>',
  '<path d="M 20 20 L 60 20 L 60 40 Z" fill="none" stroke="#000000" stroke-width="0.5"/>',
  '</svg>',
].join('')
const PDF_BYTES = '%PDF-1.7\nbody'

type Ctx = {
  respond(value: unknown): void
  raw(text: string): void
  end(): void
  stderr(text: string): void
}

type ServeHandler = (request: Record<string, unknown>, ctx: Ctx) => void

type Behaviour = {
  serve?: ServeHandler
  export?: (argv: readonly string[]) => void
}

function fakeSpawner(behaviour: Behaviour = {}): {
  spawner: SubprocessSpawner
  requests: Record<string, unknown>[]
  spawns: SubprocessSpawnSpec[]
} {
  const requests: Record<string, unknown>[] = []
  const spawns: SubprocessSpawnSpec[] = []
  const spawner: SubprocessSpawner = {
    spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
      spawns.push(spec)
      if (spec.argv.includes('--export')) {
        const target = spec.argv[3] as string
        if (behaviour.export === undefined) writeFileSync(target, 'DXF')
        else behaviour.export(spec.argv)
        return {
          stdin: undefined,
          stdout: undefined,
          stderr: undefined,
          control: undefined,
          collected: { stderr: { readFrom: () => ({ text: '', nextOffset: 0, lossy: false }) } },
          done: Promise.resolve({ exitCode: 0, signal: null }),
          terminate() {},
          waitForExit: () => Promise.resolve(true),
        }
      }
      const stdin = new PassThrough()
      const stdout = new PassThrough()
      let ended = false
      let settle: (outcome: SubprocessOutcome) => void = () => undefined
      const done = new Promise<SubprocessOutcome>((resolve) => { settle = resolve })
      const close = (outcome: SubprocessOutcome): void => {
        if (ended) return
        ended = true
        stdout.end()
        settle(outcome)
      }
      const ctx: Ctx = {
        respond(value) { ctx.raw(JSON.stringify(value)) },
        raw(text) { if (!ended) stdout.write(`${text}\n`) },
        end() { close({ exitCode: 0, signal: null }) },
        stderr(text) { void text },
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
      ctx.raw(JSON.stringify({ ok: true, ready: true, version: '2026.53' }))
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
  return { spawner, requests, spawns }
}

function standardServe(options: {
  open?: unknown
  audit?: unknown
  plot?: unknown
  content?: string
  write?: boolean
} = {}): ServeHandler {
  return (request, ctx) => {
    if (request['op'] === 'open') {
      ctx.respond(options.open ?? { ok: true })
      return
    }
    if (request['op'] === 'audit') {
      ctx.respond(options.audit ?? { ok: true, document_id: 1, bounds: BOUNDS })
      return
    }
    if (request['protocol'] === 1 && request['op'] === 'plot') {
      const path = String(request['path'])
      if (options.write !== false) writeFileSync(path, options.content ?? OUTLINED_SVG)
      ctx.respond(options.plot ?? { ok: true, result: { path, pages: 1, page_sizes: [[297, 210]] } })
      return
    }
    ctx.respond({ ok: false, error: 'unexpected request' })
  }
}

const dirs: string[] = []

afterEach(() => {
  vi.unstubAllEnvs()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function workDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-render-cad-'))
  dirs.push(dir)
  return dir
}

function sourceFile(dir: string, name = 'source.dwg'): string {
  const path = join(dir, name)
  writeFileSync(path, 'CAD')
  return path
}

function depsFor(dir: string, spawner: SubprocessSpawner, extra: Partial<RenderCadBaseDrawingDeps> = {}): RenderCadBaseDrawingDeps {
  return {
    enabled: true,
    resolveCwd: async () => dir,
    workspaceRoot: dir,
    executable: EXECUTABLE,
    renderTimeoutMs: 5_000,
    subprocess: () => spawner,
    ...extra,
  }
}

async function runTool(
  deps: RenderCadBaseDrawingDeps,
  args: Record<string, unknown>,
  signal: AbortSignal = new AbortController().signal,
): Promise<{ tool: ReturnType<typeof createRenderCadBaseDrawingTool>; value: RenderCadBaseDrawingOutput }> {
  const tool = createRenderCadBaseDrawingTool(deps)
  const value = await tool.execute(args, { signal } as never) as RenderCadBaseDrawingOutput
  return { tool, value }
}

async function toolError(promise: Promise<unknown>): Promise<{ code: string | undefined; message: string }> {
  try {
    await promise
  } catch (error) {
    const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined
    return { code, message: error instanceof Error ? error.message : String(error) }
  }
  throw new Error('expected the tool to fail')
}

describe('render_cad_base_drawing tool', () => {
  it('renders a DWG to the default SVG path and reports checks', async () => {
    const dir = workDir()
    sourceFile(dir)
    const { spawner, requests, spawns } = fakeSpawner({ serve: standardServe() })
    const { tool, value } = await runTool(depsFor(dir, spawner), { source_path: 'source.dwg' })
    expect(value).toMatchObject({
      source_path: 'source.dwg',
      output_path: 'source.figure.svg',
      format: 'svg',
      pages: 1,
      page_sizes_mm: [[297, 210]],
      server_version: '2026.53',
      used_dxf_fallback: false,
      bounds: [10, 20, 110, 70],
      window: [5, 17.5, 115, 72.5],
      warnings: [],
    })
    expect(value.checks.every(check => check.ok)).toBe(true)
    expect(spawns).toHaveLength(1)
    expect(spawns[0]?.argv).toEqual([EXECUTABLE, '--serve'])
    expect(requests[2]).toMatchObject({
      area: 'window',
      window: [5, 17.5, 115, 72.5],
      paper: 'ISO_A4_(210.00_x_297.00_MM)',
      plot_style: 'monochrome.ctb',
      text_as_outlines: true,
    })
    expect(readdirSync(dir).filter(name => name.includes('.tmp'))).toEqual([])
    const text = tool.output.render({}, value).map(block => block.type === 'text' ? block.text : '').join('\n')
    expect(text).toContain('底图出图：source.dwg → source.figure.svg（svg，1 页）')
    expect(text).toContain('后置校验：5/5 项通过')
  })

  it('renders PDF with config overrides and appends the PDF verification warning', async () => {
    const dir = workDir()
    sourceFile(dir)
    const { spawner, requests } = fakeSpawner({
      serve: standardServe({
        content: PDF_BYTES,
        plot: { ok: true, result: { path: 'x', pages: 2, page_sizes: [[297, 210], [210, 297]] } },
      }),
    })
    const deps = depsFor(dir, spawner, {
      plotConfig: { paper: 'ISO_A3_(297.00_x_420.00_MM)', plotStyle: 'ocad.ctb', windowPaddingRatio: 0.1 },
    })
    const { tool, value } = await runTool(deps, { source_path: 'source.dwg', output_path: 'out.pdf' })
    expect(value).toMatchObject({ format: 'pdf', pages: 2, page_sizes_mm: [[297, 210], [210, 297]] })
    expect(value.warnings).toHaveLength(1)
    expect(value.warnings[0]).toContain('PDF 后置校验仅检查文件头')
    expect(requests[2]).toMatchObject({
      paper: 'ISO_A3_(297.00_x_420.00_MM)',
      plot_style: 'ocad.ctb',
      window: [0, 15, 120, 75],
    })
    expect(requests[2]?.['text_as_outlines']).toBeUndefined()
    const text = tool.output.render({}, value).map(block => block.type === 'text' ? block.text : '').join('\n')
    expect(text).toContain('PDF 后置校验仅检查文件头')
  })

  it('reports the DXF fallback warning and renders it in the text output', async () => {
    const dir = workDir()
    sourceFile(dir)
    let opens = 0
    const standard = standardServe()
    const { spawner, requests, spawns } = fakeSpawner({
      serve: (request, ctx) => {
        if (request['op'] === 'open') {
          opens += 1
          if (opens === 1) {
            ctx.respond({ ok: false, error: 'open: Parse error' })
            return
          }
        }
        standard(request, ctx)
      },
    })
    const { tool, value } = await runTool(depsFor(dir, spawner), { source_path: 'source.dwg' })
    expect(value.used_dxf_fallback).toBe(true)
    expect(value.warnings).toHaveLength(1)
    expect(value.warnings[0]).toContain('临时 DXF 回退出图')
    expect(requests.filter(request => request['op'] === 'open')).toHaveLength(2)
    expect(spawns.some(spec => spec.argv.includes('--export'))).toBe(true)
    const text = tool.output.render({}, value).map(block => block.type === 'text' ? block.text : '').join('\n')
    expect(text).toContain('经 --export 临时 DXF 回退出图')
  })

  it('falls back to the DSH_OPEN_CAD_STUDIO environment when no executable is configured', async () => {
    const dir = workDir()
    sourceFile(dir)
    vi.stubEnv('DSH_OPEN_CAD_STUDIO', EXECUTABLE)
    const { spawner, spawns } = fakeSpawner({ serve: standardServe() })
    const outcome = await runTool({
      enabled: true,
      resolveCwd: async () => dir,
      workspaceRoot: dir,
      renderTimeoutMs: 5_000,
      subprocess: () => spawner,
    }, { source_path: 'source.dwg' })
    expect(outcome.value.format).toBe('svg')
    expect(spawns[0]?.argv[0]).toBe(EXECUTABLE)
  })

  it('rejects missing, mis-typed, directory, and unreadable source paths', async () => {
    const dir = workDir()
    const { spawner } = fakeSpawner({ serve: standardServe() })
    const deps = depsFor(dir, spawner)
    expect(await toolError(runTool(deps, { source_path: 'missing.dwg' }))).toMatchObject({ code: 'file_not_found' })
    expect(await toolError(runTool(deps, { source_path: 'note.txt' }))).toMatchObject({ code: 'invalid_tool_input' })
    mkdirSync(join(dir, 'folder.dwg'))
    const notFile = await toolError(runTool(deps, { source_path: 'folder.dwg' }))
    expect(notFile.code).toBe('invalid_tool_input')
    expect(notFile.message).toContain('不是文件')
    const unreadable = await toolError(runTool(deps, { source_path: 'bad\0.dwg' }))
    expect(unreadable.code).toBe('invalid_tool_input')
    expect(unreadable.message).toContain('不可读')
  })

  it('rejects output paths outside the workspace or with unsupported extensions', async () => {
    const dir = workDir()
    sourceFile(dir)
    const ws = join(dir, 'ws')
    mkdirSync(ws)
    const { spawner } = fakeSpawner({ serve: standardServe() })
    const deps = depsFor(dir, spawner, { workspaceRoot: ws })
    const outsideDefault = await toolError(runTool(deps, { source_path: 'source.dwg' }))
    expect(outsideDefault.code).toBe('invalid_tool_input')
    expect(outsideDefault.message).toContain('源文件不在工作区内')
    const badExt = await toolError(runTool(deps, { source_path: 'source.dwg', output_path: 'out.png' }))
    expect(badExt.code).toBe('invalid_tool_input')
    expect(badExt.message).toContain('必须以 .svg 或 .pdf 结尾')
    const escaping = await toolError(runTool(deps, { source_path: 'source.dwg', output_path: '../escape.svg' }))
    expect(escaping.code).toBe('invalid_tool_input')
    expect(escaping.message).toContain('越出工作区')
    const inside = await runTool(deps, { source_path: 'source.dwg', output_path: join('ws', 'out.svg') })
    expect(inside.value.output_path).toBe(join('ws', 'out.svg'))
    expect(readFileSync(join(ws, 'out.svg'), 'utf8')).toContain('stroke="#000000"')
    writeFileSync(join(ws, 'existing.svg'), 'OLD')
    const replaced = await runTool(deps, { source_path: 'source.dwg', output_path: join('ws', 'existing.svg') })
    expect(replaced.value.output_path).toBe(join('ws', 'existing.svg'))
    expect(readFileSync(join(ws, 'existing.svg'), 'utf8')).toContain('stroke="#000000"')
  })

  it('falls back to the call directory as the workspace root when none is configured', async () => {
    const dir = workDir()
    sourceFile(dir)
    const { spawner } = fakeSpawner({ serve: standardServe() })
    const { value } = await runTool({
      enabled: true,
      resolveCwd: async () => dir,
      executable: EXECUTABLE,
      renderTimeoutMs: 5_000,
      subprocess: () => spawner,
    }, { source_path: 'source.dwg' })
    expect(value.output_path).toBe('source.figure.svg')
  })

  it('requires the subprocess service and fails when the output directory cannot be created', async () => {
    const dir = workDir()
    sourceFile(dir)
    const { spawner } = fakeSpawner({ serve: standardServe() })
    const withoutSubprocess: RenderCadBaseDrawingDeps = {
      enabled: true,
      resolveCwd: async () => dir,
      workspaceRoot: dir,
      renderTimeoutMs: 5_000,
    }
    const noSubprocess = await toolError(runTool(withoutSubprocess, { source_path: 'source.dwg' }))
    expect(noSubprocess.code).toBe('setup_required')
    expect(noSubprocess.message).toContain('subprocess 服务')
    expect(await toolError(runTool(depsFor(dir, spawner, { subprocess: () => undefined }), { source_path: 'source.dwg' }))).toMatchObject({
      code: 'setup_required',
    })
    writeFileSync(join(dir, 'blocker'), 'x')
    const mkdirFailure = await toolError(runTool(depsFor(dir, spawner), {
      source_path: 'source.dwg',
      output_path: 'blocker/out.svg',
    }))
    expect(mkdirFailure.code).toBe('tool_execution_failed')
    expect(mkdirFailure.message).toContain('输出目录不可用')
  })

  it('maps aborts before and during execution to tool_aborted', async () => {
    const dir = workDir()
    sourceFile(dir)
    const { spawner } = fakeSpawner({ serve: standardServe() })
    const aborted = new AbortController()
    aborted.abort()
    expect(await toolError(runTool(depsFor(dir, spawner), { source_path: 'source.dwg' }, aborted.signal)))
      .toMatchObject({ code: 'tool_aborted' })

    const inFlight = new AbortController()
    const stalling = fakeSpawner({
      serve: (request) => {
        if (request['op'] === 'open') setTimeout(() => { inFlight.abort() }, 15)
      },
    })
    const during = await toolError(runTool(depsFor(dir, stalling.spawner), { source_path: 'source.dwg' }, inFlight.signal))
    expect(during.code).toBe('tool_aborted')
  })

  it('maps runtime failures to setup_required and tool_execution_failed', async () => {
    const dir = workDir()
    sourceFile(dir)
    const { spawner } = fakeSpawner({ serve: standardServe() })
    const notInstalled = await toolError(runTool(depsFor(dir, spawner, { executable: '/definitely/missing/OpenCADStudio' }), { source_path: 'source.dwg' }))
    expect(notInstalled.code).toBe('setup_required')
    expect(notInstalled.message).toContain('OpenCADStudio')

    const dxf = join(dir, 'source.dxf')
    writeFileSync(dxf, 'DXF')
    const openFail = fakeSpawner({ serve: standardServe({ open: { ok: false, error: 'bad dxf' } }) })
    const failed = await toolError(runTool(depsFor(dir, openFail.spawner), { source_path: 'source.dxf' }))
    expect(failed.code).toBe('tool_execution_failed')
    expect(failed.message).toContain('底图出图失败')

    const invalid = fakeSpawner({
      serve: standardServe({
        content: '<svg xmlns="http://www.w3.org/2000/svg" width="297mm" height="210mm" viewBox="0 0 297 210"><text x="10" y="10">图1</text></svg>',
      }),
    })
    const rejected = await toolError(runTool(depsFor(dir, invalid.spawner), { source_path: 'source.dwg' }))
    expect(rejected.code).toBe('tool_execution_failed')
    expect(rejected.message).toContain('后置校验未通过')
  })
})


describe('render_cad_base_drawing tool review fixes', () => {
  it('fails with setup_required when the deployment gate is off', async () => {
    const dir = workDir()
    sourceFile(dir)
    const { spawner } = fakeSpawner({ serve: standardServe() })
    const deps = depsFor(dir, spawner, { enabled: false })
    const disabled = await toolError(runTool(deps, { source_path: 'source.dwg' }))
    expect(disabled.code).toBe('setup_required')
    expect(disabled.message).toContain('cadBaseDrawingEnabled')
    const { enabled: _omit, ...withoutGate } = deps
    expect(await toolError(runTool(withoutGate, { source_path: 'source.dwg' }))).toMatchObject({ code: 'setup_required' })
  })

  it('does not create the output directory when OpenCADStudio is missing', async () => {
    const dir = workDir()
    sourceFile(dir)
    const { spawner } = fakeSpawner({ serve: standardServe() })
    const deps = depsFor(dir, spawner, { executable: '/definitely/missing/OpenCADStudio' })
    const failed = await toolError(runTool(deps, { source_path: 'source.dwg', output_path: 'newdir/out.svg' }))
    expect(failed.code).toBe('setup_required')
    expect(existsSync(join(dir, 'newdir'))).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('rejects a symlink output target inside the workspace', async () => {
    const dir = workDir()
    sourceFile(dir)
    symlinkSync(join(dir, 'outside-target.svg'), join(dir, 'link.svg'))
    const { spawner } = fakeSpawner({ serve: standardServe() })
    const failed = await toolError(runTool(depsFor(dir, spawner), { source_path: 'source.dwg', output_path: 'link.svg' }))
    expect(failed.code).toBe('invalid_tool_input')
    expect(failed.message).toContain('符号链接')
  })

  it('reports an unreadable output target path as invalid input', async () => {
    const dir = workDir()
    sourceFile(dir)
    const { spawner } = fakeSpawner({ serve: standardServe() })
    const failed = await toolError(runTool(depsFor(dir, spawner), {
      source_path: 'source.dwg',
      output_path: 'bad\0.svg',
    }))
    expect(failed.code).toBe('invalid_tool_input')
    expect(failed.message).toContain('不可访问')
  })
})
