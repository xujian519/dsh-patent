import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { SubprocessHandle, SubprocessOutcome, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { findOpenCadStudio, renderOcsDrawingSvg } from '../src/figure/cad-base-drawing-adapter-runtime.ts'
import { OCS_PINNED_VERSION } from '../src/figure/ocs-drawing-port.ts'
import type { OcsDrawingEntity } from '../src/figure/ocs-drawing-port.ts'
import type { SubprocessSpawner } from '../src/figure/subprocess-render.ts'
import { svgToDxf } from '../src/figure/svg-to-dxf.ts'

/**
 * 真实 Open CAD Studio 草稿绘制 smoke：仅在本机装有 OpenCADStudio 时运行（无则整组跳过）。
 * 用 `--serve` 在 `DSH-` 角色图层上绘制金标准图元，存中间 DXF 并出 SVG，核对角色图层
 * 分组、文字转曲、墨迹在页内且留白为正，以及钉住版本。CI 覆盖率 lane 不装 OpenCADStudio，
 * 此组在 CI 跳过；协议与错误分类由 `ocs-drawing-adapter-runtime.spec.ts` 的假子进程覆盖。
 */

const hasOpenCadStudio = findOpenCadStudio() !== undefined

/** 把 node:child_process.spawn 适配为带 stdin/stdout 管道的 SubprocessRuntime（仅本测试所需字段）。 */
function pipeSubprocess(): SubprocessSpawner {
  return {
    spawn(spec: SubprocessSpawnSpec): SubprocessHandle {
      const child = spawn(spec.argv[0] as string, spec.argv.slice(1), {
        cwd: spec.cwd,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      let stderrText = ''
      child.stderr.on('data', (chunk: Buffer) => { stderrText += chunk.toString('utf8') })
      const done = new Promise<SubprocessOutcome>((resolve, reject) => {
        child.on('error', reject)
        child.on('close', (exitCode, signal) => { resolve({ exitCode, signal }) })
      })
      const stdinMode = spec.stdio.stdin
      if (stdinMode !== 'pipe') {
        const data = typeof stdinMode === 'object' && stdinMode !== null && 'data' in stdinMode
          ? stdinMode.data
          : undefined
        child.stdin.end(data)
      }
      const stdoutMode = spec.stdio.stdout
      const stdout = stdoutMode === 'pipe' ? child.stdout : undefined
      if (stdout === undefined) child.stdout.resume()
      if (stdoutMode === 'pipe') child.stderr.resume()
      const abort = (): void => {
        child.kill('SIGTERM')
        const killTimer = setTimeout(() => { child.kill('SIGKILL') }, 3_000)
        killTimer.unref()
        child.once('close', () => { clearTimeout(killTimer) })
      }
      if (spec.signal?.aborted === true) abort()
      else spec.signal?.addEventListener('abort', abort, { once: true })
      return {
        stdin: stdinMode === 'pipe' ? child.stdin : undefined,
        stdout,
        stderr: undefined,
        control: undefined,
        collected: { stderr: { readFrom: () => ({ text: stderrText, nextOffset: stderrText.length, lossy: false }) } },
        done,
        terminate: abort,
        waitForExit: () => done.then(() => true),
      }
    },
  }
}

const GOLDEN_ENTITIES: OcsDrawingEntity[] = [
  { type: 'polyline', role: 'ink', points: [[0, 0], [100, 0], [100, 60], [0, 60]], closed: true },
  { type: 'circle', role: 'ink', center: [70, 30], radius: 10 },
  { type: 'line', role: 'leader', from: [10, 40], to: [40, 40] },
  { type: 'text', role: 'numeral', text: '1', at: [42, 39], heightMm: 4 },
  { type: 'line', role: 'centerline', from: [-5, 30], to: [105, 30] },
  { type: 'hatch', role: 'hatch', boundary: [[10, 5], [50, 5], [50, 20], [10, 20]], pattern: 'ANSI31', patternScale: 1, patternAngleDeg: 45 },
]

const GOLDEN_LAYERS = ['DSH-INK', 'DSH-LEADER', 'DSH-NUMERAL', 'DSH-CENTERLINE', 'DSH-HATCH']

const BASE_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="80mm" viewBox="0 0 120 80">',
  '<rect x="10" y="10" width="45" height="30" fill="none" stroke="#000000" stroke-width="0.5"/>',
  '<circle cx="85" cy="25" r="12" fill="none" stroke="#000000" stroke-width="0.5"/>',
  '</svg>',
].join('')

describe.skipIf(!hasOpenCadStudio)('real OpenCADStudio draft drawing port (needs OpenCADStudio installed)', () => {
  let outDir = ''
  let baseDxf = ''

  beforeAll(async () => {
    outDir = await mkdtemp(join(tmpdir(), 'dsh-ocs-drawing-real-'))
    baseDxf = join(outDir, 'base.dxf')
    const { dxf } = svgToDxf(BASE_SVG)
    // 客户底图：写一份合成 DXF 供打开用例使用
    const { writeFileSync } = await import('node:fs')
    writeFileSync(baseDxf, dxf)
  })

  afterAll(async () => {
    if (outDir !== '') await rm(outDir, { recursive: true, force: true })
  })

  it('draws the golden entities into DSH role layers, saves DXF, and plots a checked SVG within 30 s', async () => {
    const svgPath = join(outDir, 'golden.svg')
    const dxfPath = join(outDir, 'golden.dxf')
    const started = Date.now()
    const outcome = await renderOcsDrawingSvg(pipeSubprocess(), {
      entities: GOLDEN_ENTITIES,
      svgPath,
      dxfPath,
    }, { renderTimeoutMs: 20_000 })
    const elapsedMs = Date.now() - started
    if (!outcome.ok) throw new Error(`render failed: ${outcome.code} ${outcome.error}`)
    expect(outcome.serverVersion).toBe(OCS_PINNED_VERSION)
    expect(outcome.layers).toEqual(GOLDEN_LAYERS)
    expect(outcome.pages).toBeGreaterThanOrEqual(1)
    expect(outcome.checks.every(check => check.ok)).toBe(true)
    expect(outcome.checks.map(check => check.name)).toContain('svg-role-layers')
    expect(elapsedMs).toBeLessThan(30_000)

    const svg = readFileSync(svgPath, 'utf8')
    expect(svg).not.toContain('<text')
    expect(svg).not.toContain('<image')
    for (const layer of GOLDEN_LAYERS) expect(svg).toContain(`data-layer="${layer}"`)
    expect((await stat(dxfPath)).size).toBeGreaterThan(0)
    const dxf = readFileSync(dxfPath, 'utf8')
    for (const layer of GOLDEN_LAYERS) expect(dxf).toContain(layer)
  }, 60_000)

  it('rejects a pinned-version mismatch before drawing', async () => {
    const outcome = await renderOcsDrawingSvg(pipeSubprocess(), {
      entities: GOLDEN_ENTITIES,
      svgPath: join(outDir, 'mismatch.svg'),
      dxfPath: join(outDir, 'mismatch.dxf'),
    }, { renderTimeoutMs: 20_000, pinnedVersion: '1999.00' })
    expect(outcome).toMatchObject({ ok: false, code: 'version_mismatch' })
    if (!outcome.ok) expect(outcome.error).toContain(OCS_PINNED_VERSION)
  }, 60_000)

  it('draws over a customer base drawing without touching its bytes or layers', async () => {
    const before = readFileSync(baseDxf, 'utf8')
    const svgPath = join(outDir, 'on-base.svg')
    const dxfPath = join(outDir, 'on-base.dxf')
    const outcome = await renderOcsDrawingSvg(pipeSubprocess(), {
      entities: GOLDEN_ENTITIES,
      svgPath,
      dxfPath,
      baseDrawingPath: baseDxf,
    }, { renderTimeoutMs: 20_000 })
    if (!outcome.ok) throw new Error(`render failed: ${outcome.code} ${outcome.error}`)
    expect(outcome.usedDxfFallback).toBe(false)
    expect(readFileSync(baseDxf, 'utf8')).toBe(before)
    const svg = readFileSync(svgPath, 'utf8')
    for (const layer of GOLDEN_LAYERS) expect(svg).toContain(`data-layer="${layer}"`)
    expect(existsSync(dxfPath)).toBe(true)
    const dxf = readFileSync(dxfPath, 'utf8')
    for (const layer of GOLDEN_LAYERS) expect(dxf).toContain(layer)
  }, 60_000)
})
