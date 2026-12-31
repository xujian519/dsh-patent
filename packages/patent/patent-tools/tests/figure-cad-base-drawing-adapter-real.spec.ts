import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { SubprocessHandle, SubprocessOutcome, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { findOpenCadStudio, renderCadBaseDrawingPlot } from '../src/figure/cad-base-drawing-adapter-runtime.ts'
import type { SubprocessSpawner } from '../src/figure/subprocess-render.ts'
import { svgToDxf } from '../src/figure/svg-to-dxf.ts'

/**
 * 真实 OpenCADStudio 端到端 smoke：仅在本机装有 OpenCADStudio 时运行（无则整组跳过）。
 * 用仓库自身的 svgToDxf 生成合成 DXF 底图，经真实 `--serve` 会话出 SVG 与 PDF，
 * 验证协议、默认出图配置（外扩窗口 / 单色 / 转曲）与后置校验的整条链路。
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

const SOURCE_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="80mm" viewBox="0 0 120 80">',
  '<rect x="10" y="10" width="45" height="30" fill="none" stroke="#000000" stroke-width="0.5"/>',
  '<circle cx="85" cy="25" r="12" fill="none" stroke="#000000" stroke-width="0.5"/>',
  '<text x="15" y="65" font-size="5" fill="#000000">图1 测试</text>',
  '</svg>',
].join('')

describe.skipIf(!hasOpenCadStudio)('real OpenCADStudio base drawing adapter (needs OpenCADStudio installed)', () => {
  let outDir = ''
  let sourceDxf = ''

  beforeAll(async () => {
    outDir = await mkdtemp(join(tmpdir(), 'dsh-cad-base-real-'))
    sourceDxf = join(outDir, 'source.dxf')
    writeFileSync(sourceDxf, svgToDxf(SOURCE_SVG).dxf)
  })

  afterAll(async () => {
    if (outDir !== '') await rm(outDir, { recursive: true, force: true })
  })

  it('renders the DXF to a checked outlined monochrome SVG through the real serve session', async () => {
    const outputPath = join(outDir, 'out.svg')
    const outcome = await renderCadBaseDrawingPlot(
      pipeSubprocess(),
      { sourcePath: sourceDxf, outputPath },
      { renderTimeoutMs: 20_000 },
    )
    expect(outcome).toMatchObject({ ok: true, path: outputPath, usedDxfFallback: false })
    if (!outcome.ok) return
    expect(outcome.serverVersion).not.toBe('unknown')
    expect(outcome.pages).toBeGreaterThanOrEqual(1)
    expect(outcome.checks.every(check => check.ok)).toBe(true)
    expect(outcome.checks.map(check => check.name)).toContain('svg-text-outlined')
  }, 60_000)

  it('renders the DXF to a PDF with a valid header', async () => {
    const outputPath = join(outDir, 'out.pdf')
    const outcome = await renderCadBaseDrawingPlot(
      pipeSubprocess(),
      { sourcePath: sourceDxf, outputPath },
      { renderTimeoutMs: 20_000 },
    )
    expect(outcome).toMatchObject({ ok: true, path: outputPath })
    if (!outcome.ok) return
    expect(outcome.checks).toEqual([
      expect.objectContaining({ name: 'pdf-signature', ok: true }),
    ])
  }, 60_000)
})
