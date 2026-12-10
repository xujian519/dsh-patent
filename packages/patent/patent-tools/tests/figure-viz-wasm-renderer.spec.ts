import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createVizLayoutRenderer,
  createVizWasmRenderer,
  renderWithVizWasm,
  vizLoadFailureMessage,
} from '../src/figure/viz-wasm-renderer.ts'
import type { GraphvizRenderSpec } from '../src/figure/graphviz-renderer.ts'
import { GraphvizLayoutRenderError } from '../src/figure/solver/contracts.ts'
import type { VizInstance } from '../src/figure/viz-wasm-renderer.ts'

// 写盘失败可被单次置为「非 Error 抛出」：验证错误文案对非 Error 拒绝值同样成立。
const mockFs = vi.hoisted(() => ({ failWritePath: '' }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    writeFile: ((...args: Parameters<typeof actual.writeFile>) => {
      if (args[0] === mockFs.failWritePath) {
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- drives the non-Error rejection branch
        return Promise.reject('plain-write-boom')
      }
      return actual.writeFile(...args)
    }) as typeof actual.writeFile,
  }
})

let temp: string | undefined

afterEach(async () => {
  mockFs.failWritePath = ''
  if (temp !== undefined) {
    await rm(temp, { recursive: true, force: true })
    temp = undefined
  }
})

async function tempDir(): Promise<string> {
  temp = await mkdtemp(join(tmpdir(), 'viz-wasm-'))
  return temp
}

function spec(overrides: Partial<GraphvizRenderSpec> = {}): GraphvizRenderSpec {
  return { dot: 'digraph { a -> b }', filename: 'fig1', format: 'svg', engine: 'dot', outputDir: '/tmp', ...overrides }
}

function stubViz(renderString: VizInstance['renderString']): VizInstance {
  return { renderString }
}

describe('renderWithVizWasm', () => {
  it('真实内置引擎渲染 SVG 并写盘', async () => {
    const dir = await tempDir()
    const outcome = await renderWithVizWasm(spec({ outputDir: dir }))
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.path).toBe(join(dir, 'fig1.svg'))
    const svg = await readFile(outcome.path, 'utf8')
    expect(svg).toContain('<svg')
    expect(svg).toContain('</svg>')
  })

  it('文件名经 sanitizeDotFilename 清洗', async () => {
    const dir = await tempDir()
    const outcome = await renderWithVizWasm(spec({ outputDir: dir, filename: 'a/b\\c' }))
    expect(outcome.ok).toBe(true)
    if (!outcome.ok) return
    expect(outcome.path).toBe(join(dir, 'a_b_c.svg'))
  })

  it('加载失败映射 not_installed 并指明内置引擎', async () => {
    const dir = await tempDir()
    const render = createVizWasmRenderer({ loadViz: () => Promise.reject(new Error('wasm 资产缺失')) })
    const outcome = await render(spec({ outputDir: dir }))
    expect(outcome).toEqual({ ok: false, code: 'not_installed', error: vizLoadFailureMessage('wasm 资产缺失') })
    expect(!outcome.ok && outcome.error).toContain('@viz-js/viz')
  })

  it('渲染错误映射 render_failed 并保留 Graphviz 报错文本', async () => {
    const dir = await tempDir()
    const render = createVizWasmRenderer({
      loadViz: () => Promise.resolve(stubViz(() => { throw new Error('syntax error in line 1 near }') })),
    })
    const outcome = await render(spec({ outputDir: dir }))
    expect(outcome).toEqual({ ok: false, code: 'render_failed', error: 'Graphviz WASM 渲染失败：syntax error in line 1 near }' })
  })

  it('写盘失败映射 render_failed', async () => {
    const dir = await tempDir()
    const render = createVizWasmRenderer({
      loadViz: () => Promise.resolve(stubViz(() => '<svg/>')),
    })
    // outputDir 指向一个文件路径，writeFile 必然失败（ENOTDIR）。
    const blocker = join(dir, 'blocker')
    const { writeFile: writeFileFs } = await import('node:fs/promises')
    await writeFileFs(blocker, 'not a dir')
    const outcome = await render(spec({ outputDir: blocker }))
    expect(!outcome.ok && outcome.code).toBe('render_failed')
    expect(!outcome.ok && outcome.error).toContain('写盘失败')
  })

  it('WASM 构建不支持 png（Phase 0 实测）→ render_failed 保留引擎报错', async () => {
    const dir = await tempDir()
    const outcome = await renderWithVizWasm(spec({ outputDir: dir, format: 'png' }))
    expect(!outcome.ok && outcome.code).toBe('render_failed')
    expect(!outcome.ok && outcome.error).toContain('not recognized')
  })

  it('渲染前已取消映射 aborted，不写盘', async () => {
    const dir = await tempDir()
    const caller = new AbortController()
    caller.abort()
    const outcome = await renderWithVizWasm(spec({ outputDir: dir, signal: caller.signal }))
    expect(outcome).toEqual({ ok: false, code: 'aborted', error: 'Graphviz WASM 渲染被调用方取消' })
    await expect(readFile(join(dir, 'fig1.svg'), 'utf8')).rejects.toThrow()
  })

  it('加载期间取消映射 aborted，不调用渲染', async () => {
    const dir = await tempDir()
    const caller = new AbortController()
    let rendered = 0
    const render = createVizWasmRenderer({
      loadViz: () => new Promise<VizInstance>((resolve) => {
        // 加载挂起期间触发取消，加载完成后渲染函数应因已取消而跳过。
        caller.abort()
        resolve(stubViz(() => { rendered += 1; return '<svg/>' }))
      }),
    })
    const outcome = await render(spec({ outputDir: dir, signal: caller.signal }))
    expect(!outcome.ok && outcome.code).toBe('aborted')
    expect(rendered).toBe(0)
  })

  it('加载失败原因不是 Error 时按 String(error) 报错', async () => {
    const dir = await tempDir()
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- drives the non-Error rejection branch
    const render = createVizWasmRenderer({ loadViz: () => Promise.reject('plain-load-boom') })
    const outcome = await render(spec({ outputDir: dir }))
    expect(outcome).toEqual({ ok: false, code: 'not_installed', error: vizLoadFailureMessage('plain-load-boom') })
  })

  it('渲染抛错原因不是 Error 时按 String(error) 报错', async () => {
    const dir = await tempDir()
    const render = createVizWasmRenderer({
      loadViz: () => Promise.resolve(stubViz(() => { throw 'plain-render-boom' })),
    })
    const outcome = await render(spec({ outputDir: dir }))
    expect(outcome).toEqual({ ok: false, code: 'render_failed', error: 'Graphviz WASM 渲染失败：plain-render-boom' })
  })

  it('渲染期间被取消时，渲染抛错仍归为 aborted', async () => {
    const dir = await tempDir()
    const caller = new AbortController()
    const render = createVizWasmRenderer({
      loadViz: () => Promise.resolve(stubViz(() => {
        caller.abort()
        throw new Error('boom')
      })),
    })
    const outcome = await render(spec({ outputDir: dir, signal: caller.signal }))
    expect(outcome).toEqual({ ok: false, code: 'aborted', error: 'Graphviz WASM 渲染被调用方取消' })
  })

  it('渲染成功但写盘前被取消时归为 aborted 且不写盘', async () => {
    const dir = await tempDir()
    const caller = new AbortController()
    const render = createVizWasmRenderer({
      loadViz: () => Promise.resolve(stubViz(() => {
        caller.abort()
        return '<svg/>'
      })),
    })
    const outcome = await render(spec({ outputDir: dir, signal: caller.signal }))
    expect(outcome).toEqual({ ok: false, code: 'aborted', error: 'Graphviz WASM 渲染被调用方取消' })
    await expect(readFile(join(dir, 'fig1.svg'), 'utf8')).rejects.toThrow()
  })

  it('写盘失败原因不是 Error 时按 String(error) 报错', async () => {
    const dir = await tempDir()
    mockFs.failWritePath = join(dir, 'fig1.svg')
    const render = createVizWasmRenderer({ loadViz: () => Promise.resolve(stubViz(() => '<svg/>')) })
    const outcome = await render(spec({ outputDir: dir }))
    expect(outcome).toEqual({ ok: false, code: 'render_failed', error: 'Graphviz WASM 渲染输出写盘失败：plain-write-boom' })
  })
})

describe('createVizLayoutRenderer', () => {
  it('renders the DOT as Graphviz json with the requested engine', async () => {
    const calls: { dot: string; format: string; engine: string }[] = []
    const render = createVizLayoutRenderer({
      loadViz: () => Promise.resolve(stubViz((dot, options) => {
        calls.push({ dot, format: options.format, engine: options.engine })
        return '{"bb":"0,0,10,10","objects":[]}'
      })),
    })
    await expect(render('digraph {}', 'neato')).resolves.toBe('{"bb":"0,0,10,10","objects":[]}')
    expect(calls).toEqual([{ dot: 'digraph {}', format: 'json', engine: 'neato' }])
  })

  it('refuses an oversized hierarchical layout before loading the engine', async () => {
    let loads = 0
    const render = createVizLayoutRenderer({
      loadViz: () => {
        loads += 1
        return Promise.resolve(stubViz(() => '{}'))
      },
    })
    await expect(render('x'.repeat(64_001), 'dot')).rejects.toMatchObject({ code: 'render-failed' })
    await expect(render('x'.repeat(64_001), 'dot')).rejects.toThrow(/64001 字符.*上限 64000/)
    expect(loads).toBe(0)
  })

  it('classifies a missing engine as not-installed and a thrown render as render-failed', async () => {
    const missing = createVizLayoutRenderer({ loadViz: () => Promise.reject(new Error('no wasm')) })
    await expect(missing('digraph {}', 'dot')).rejects.toMatchObject({ code: 'not-installed' })
    await expect(missing('digraph {}', 'dot')).rejects.toThrow(/no wasm/)
    // oxlint-disable-next-line typescript/prefer-promise-reject-errors -- non-Error loader rejection
    const missingText = createVizLayoutRenderer({ loadViz: () => Promise.reject('plain-missing') })
    await expect(missingText('digraph {}', 'dot')).rejects.toMatchObject({ code: 'not-installed' })
    await expect(missingText('digraph {}', 'dot')).rejects.toThrow(/plain-missing/)
    const broken = createVizLayoutRenderer({ loadViz: () => Promise.resolve(stubViz(() => { throw new Error('layout-boom') })) })
    await expect(broken('digraph {}', 'dot')).rejects.toMatchObject({
      code: 'render-failed',
      message: 'layout-boom',
    })
    await expect(broken('digraph {}', 'dot')).rejects.toBeInstanceOf(GraphvizLayoutRenderError)
    const brokenText = createVizLayoutRenderer({ loadViz: () => Promise.resolve(stubViz(() => { throw 'plain-boom' })) })
    await expect(brokenText('digraph {}', 'dot')).rejects.toMatchObject({ code: 'render-failed', message: 'plain-boom' })
  })

  it('applies the lower limit to force-directed engines only', async () => {
    const render = createVizLayoutRenderer({ loadViz: () => Promise.resolve(stubViz(() => '{}')) })
    await expect(render('x'.repeat(20_001), 'neato')).rejects.toThrow(/20001 字符.*上限 20000/)
    await expect(render('x'.repeat(20_000), 'neato')).resolves.toBe('{}')
    await expect(render('x'.repeat(20_001), 'dot')).resolves.toBe('{}')
  })
})
