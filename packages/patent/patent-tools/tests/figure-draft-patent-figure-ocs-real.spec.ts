import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import type { SubprocessHandle, SubprocessOutcome, SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import { createDraftPatentFigureTool } from '../src/tool/draft-patent-figure.ts'
import { findOpenCadStudio } from '../src/figure/cad-base-drawing-adapter-runtime.ts'
import type { ExportFigurePort } from '../src/figure/inkscape-renderer.ts'
import type { SubprocessSpawner } from '../src/figure/subprocess-render.ts'
import { svgToDxf } from '../src/figure/svg-to-dxf.ts'
import { disposeTrackedContexts, trackContext } from './context-lifecycle.ts'

afterEach(disposeTrackedContexts)

/**
 * 真实 Open CAD Studio 的草稿工具端到端 smoke：仅在本机装有 OpenCADStudio 时运行（无则整组跳过）。
 * 三个首批图型各跑一张真实附图：绘制 → 存中间 DXF → 出 A4 SVG 页 → 草稿落盘，
 * 并核对 findings 无 error、无 notAssessed；再跑一张客户底图改画。
 * 预览 PNG 用占位导出端口（Inkscape 导出链路已在 P2 单测与既有真实用例覆盖）。
 */

const hasOpenCadStudio = findOpenCadStudio() !== undefined
const signal = new AbortController().signal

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

function stubExport(): ExportFigurePort {
  return async (spec) => {
    writeFileSync(spec.outcomePath, 'PNG')
    return { ok: true }
  }
}

type DraftValue = {
  revision: number
  status: string
  svg_path: string
  preview_path: string
  svg_digest: string
  dxf_path?: string
  findings: { check: string; severity: string; message: string; notAssessed?: boolean }[]
  warnings: string[]
}

type DraftResult = { isError?: boolean; value?: DraftValue; content: { type: string; text?: string }[] }

function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('\n')
}

async function ctxWith(root: string): Promise<Context> {
  const ctx = trackContext(new Context())
  await ctx.use(MemorySessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SystemPrompt)
  await ctx.use(ToolRuntime)
  await ctx.use(NativeToolRegistry)
  ctx.tools.register(createDraftPatentFigureTool({
    cwd: root,
    workRoot: root,
    exportFigure: stubExport(),
    ocs: { subprocess: pipeSubprocess(), renderTimeoutMs: 30_000 },
  }))
  return ctx
}

async function runDraft(ctx: Context, args: Record<string, unknown>, callId: string): Promise<DraftResult> {
  const result = await executeToolFixture(ctx, {
    signal,
    callId: ToolCallId(callId),
    name: 'draft_patent_figure',
    arguments: args,
  })
  return result as DraftResult
}

const BASE_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="120mm" height="80mm" viewBox="0 0 120 80">',
  '<rect x="10" y="10" width="45" height="30" fill="none" stroke="#000000" stroke-width="0.5"/>',
  '<circle cx="85" cy="25" r="12" fill="none" stroke="#000000" stroke-width="0.5"/>',
  '</svg>',
].join('')

describe.skipIf(!hasOpenCadStudio)('draft_patent_figure with real OpenCADStudio (needs OpenCADStudio installed)', () => {
  it('draws one real figure per first-scope type with a saved DXF, A4 page, and clean findings', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-draft-ocs-real-'))
    mkdirSync(join(root, 'case-1'), { recursive: true })
    const ctx = await ctxWith(root)
    const cases: { typeId: string; figureNumber: number; entities: unknown[]; layers: string[] }[] = [
      {
        typeId: 'mechanical.section',
        figureNumber: 1,
        layers: ['DSH-INK', 'DSH-HATCH', 'DSH-LEADER', 'DSH-NUMERAL', 'DSH-CENTERLINE', 'DSH-CAPTION'],
        entities: [
          { type: 'polyline', role: 'ink', points: [[0, 0], [100, 0], [100, 60], [0, 60]], closed: true },
          { type: 'hatch', role: 'hatch', boundary: [[10, 10], [40, 10], [40, 30], [10, 30]], pattern: 'ANSI31', patternScale: 1, patternAngleDeg: 45 },
          { type: 'line', role: 'leader', from: [10, 45], to: [30, 45] },
          { type: 'text', role: 'numeral', text: '1', at: [32, 44], heightMm: 4 },
          { type: 'line', role: 'centerline', from: [-5, 30], to: [105, 30] },
        ],
      },
      {
        typeId: 'electrical.circuit',
        figureNumber: 2,
        layers: ['DSH-INK', 'DSH-LEADER', 'DSH-NUMERAL', 'DSH-CAPTION'],
        entities: [
          { type: 'polyline', role: 'ink', points: [[0, 0], [40, 0], [40, 20], [0, 20]], closed: true },
          { type: 'line', role: 'leader', from: [40, 10], to: [55, 10] },
          { type: 'text', role: 'numeral', text: '1', at: [57, 9], heightMm: 4 },
        ],
      },
      {
        typeId: 'mechanical.plot',
        figureNumber: 3,
        layers: ['DSH-INK', 'DSH-LEADER', 'DSH-ANNOTATION', 'DSH-CAPTION'],
        entities: [
          { type: 'polyline', role: 'ink', points: [[0, 0], [0, 40], [60, 0]] },
          { type: 'line', role: 'leader', from: [10, 30], to: [25, 30] },
          { type: 'text', role: 'annotation', text: 'A', at: [27, 29], heightMm: 4 },
        ],
      },
    ]
    try {
      for (const entry of cases) {
        const started = Date.now()
        const result = await runDraft(ctx, {
          case_id: 'case-1',
          figure_number: entry.figureNumber,
          type_id: entry.typeId,
          figure_input: { entities: entry.entities },
        }, `real-${entry.typeId}`)
        const elapsedMs = Date.now() - started
        if (result.isError === true) throw new Error(`${entry.typeId}: ${text(result)}`)
        const value = result.value as DraftValue
        expect(value.revision).toBe(1)
        expect(value.dxf_path, entry.typeId).toBe(join('case-1', 'figure-drafts', `fig-${entry.figureNumber}.dxf`))
        expect(value.findings.filter(finding => finding.severity === 'error'), entry.typeId).toEqual([])
        // 文字转曲后的轮廓数上限会给出 not-measured（info + notAssessed，非缺陷）；角色图层齐全由出图后置校验保证。
        expect(value.findings.filter(finding => finding.notAssessed === true && finding.check !== 'not-measured'), entry.typeId).toEqual([])
        const svg = readFileSync(join(root, value.svg_path), 'utf8')
        expect(svg, entry.typeId).toMatch(/width="(?:297|210)mm"/)
        expect(svg, entry.typeId).not.toContain('<text')
        for (const layer of entry.layers) expect(svg, `${entry.typeId} ${layer}`).toContain(`data-layer="${layer}"`)
        const dxfPath = join(root, 'case-1', 'figure-drafts', `fig-${entry.figureNumber}.dxf`)
        expect(statSync(dxfPath).size, entry.typeId).toBeGreaterThan(0)
        const dxf = readFileSync(dxfPath, 'utf8')
        for (const layer of entry.layers) expect(dxf, `${entry.typeId} ${layer}`).toContain(layer)
        expect(elapsedMs, entry.typeId).toBeLessThan(30_000)
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 180_000)

  it('redraws over a customer base drawing without rewriting the base file', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-draft-ocs-real-'))
    const caseDir = join(root, 'case-1')
    mkdirSync(caseDir, { recursive: true })
    const basePath = join(caseDir, 'base.dxf')
    const { dxf } = svgToDxf(BASE_SVG)
    writeFileSync(basePath, dxf)
    const before = readFileSync(basePath, 'utf8')
    const ctx = await ctxWith(root)
    try {
      const result = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: {
          base_drawing_path: 'base.dxf',
          entities: [
            { type: 'line', role: 'leader', from: [10, 10], to: [30, 10] },
            { type: 'text', role: 'numeral', text: '2', at: [32, 9], heightMm: 4 },
          ],
        },
      }, 'real-base')
      if (result.isError === true) throw new Error(text(result))
      const value = result.value as DraftValue
      expect(value.findings.filter(finding => finding.severity === 'error')).toEqual([])
      expect(readFileSync(basePath, 'utf8')).toBe(before)
      const svg = readFileSync(join(root, value.svg_path), 'utf8')
      for (const layer of ['DSH-LEADER', 'DSH-NUMERAL', 'DSH-CAPTION']) {
        expect(svg).toContain(`data-layer="${layer}"`)
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 120_000)
})
