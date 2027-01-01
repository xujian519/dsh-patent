import { describe, expect, it, afterEach } from 'vitest'
import { performance } from 'node:perf_hooks'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createDraftPatentFigureTool } from '../src/tool/draft-patent-figure.ts'
import type { DraftPatentFigureDeps } from '../src/tool/draft-patent-figure.ts'
import { finalizeFigureDraft } from '../src/figure/draft.ts'
import { figureDraftPath, publishFigureDraft, readFigureDraftFile } from '../src/figure/draft-store.ts'
import type { ExportFigurePort, InkscapeOutlineOutcome } from '../src/figure/inkscape-renderer.ts'
import { resolveDrawingStyle } from '../src/figure/style.ts'
import { disposeTrackedContexts, trackContext } from './context-lifecycle.ts'

afterEach(disposeTrackedContexts)

const signal = new AbortController().signal

const SECTION_INPUT = {
  sections: {
    parts: [
      { outline: [[0, 0], [40, 0], [40, 20], [0, 20]], hatch: { angle_deg: 45, spacing_mm: 3, direction: 'forward' } },
    ],
    labels: [{ text: '1', at: [52, 10], from: [40, 10] }],
  },
}

const SECTION_INPUT_2 = {
  sections: {
    parts: [
      { outline: [[0, 0], [60, 0], [60, 20], [0, 20]], hatch: { angle_deg: 45, spacing_mm: 3, direction: 'forward' } },
    ],
    labels: [{ text: '1', at: [72, 10], from: [60, 10] }],
  },
}

type DraftValue = {
  revision: number
  status: string
  svg_path: string
  preview_path: string
  svg_digest: string
  findings: { check: string; severity: string; message: string; notAssessed?: boolean }[]
  warnings: string[]
}

function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(block => block.type === 'text').map(block => block.text ?? '').join('')
}

/** 模拟 Inkscape 导出端口：写出占位 PNG 并记录调用。 */
function stubExport(): { port: ExportFigurePort; calls: { path: string; outcomePath: string; format: string; svgExisted: boolean }[] } {
  const calls: { path: string; outcomePath: string; format: string; svgExisted: boolean }[] = []
  const port: ExportFigurePort = async (spec) => {
    calls.push({ path: spec.path, outcomePath: spec.outcomePath, format: spec.format, svgExisted: existsSync(spec.path) })
    writeFileSync(spec.outcomePath, 'PNG')
    return { ok: true }
  }
  return { port, calls }
}

async function ctxWith(deps: DraftPatentFigureDeps): Promise<Context> {
  const ctx = trackContext(new Context())
  await ctx.use(MemorySessionDataService)
  await ctx.use(SessionProjectionRegistry)
  await ctx.use(SystemPrompt)
  await ctx.use(ToolRuntime)
  await ctx.use(NativeToolRegistry)
  ctx.tools.register(createDraftPatentFigureTool(deps))
  return ctx
}

type DraftResult = { isError?: boolean; value?: DraftValue; content: { type: string; text?: string }[] }

async function runDraft(
  ctx: Context,
  argumentsValue: Record<string, unknown>,
  callId = 'draft',
): Promise<DraftResult> {
  const result = await executeToolFixture(ctx, {
    signal,
    callId: ToolCallId(callId),
    name: 'draft_patent_figure',
    arguments: argumentsValue,
  })
  return result as DraftResult
}

describe('draft_patent_figure', () => {
  it('renders a first revision, writes the draft SVG and preview, and stores the draft', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-draft-tool-'))
    const { port, calls } = stubExport()
    const ctx = await ctxWith({ cwd: root, workRoot: root, exportFigure: port, targetOffice: 'cnipa' })
    try {
      const result = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: SECTION_INPUT,
      })
      if (result.isError === true) throw new Error(text(result))
      const value = result.value as DraftValue
      expect(value.revision).toBe(1)
      expect(value.status).toBe('draft')
      expect(value.svg_digest).toMatch(/^[0-9a-f]{64}$/)
      expect(value.findings.every(finding => typeof finding.check === 'string' && ['error', 'warning', 'info'].includes(finding.severity))).toBe(true)
      const svgPath = join(root, value.svg_path)
      const previewPath = join(root, value.preview_path)
      expect(svgPath).toBe(join(root, 'case-1', 'figure-drafts', 'fig-1.svg'))
      expect(previewPath).toBe(join(root, 'case-1', 'figure-drafts', 'fig-1.preview.png'))
      expect(readFileSync(svgPath, 'utf8')).toContain('<svg')
      expect(readFileSync(svgPath, 'utf8')).toContain('图1')
      expect(readFileSync(previewPath, 'utf8')).toBe('PNG')
      expect(calls).toEqual([{ path: svgPath, outcomePath: previewPath, format: 'png', svgExisted: true }])

      const stored = await readFigureDraftFile(join(root, 'case-1'), 1)
      expect(stored?.revision).toBe(1)
      expect(stored?.status).toBe('draft')
      expect(stored?.svgDigest).toBe(value.svg_digest)
      expect(stored?.previewPath).toBe(previewPath)
      expect(stored?.input).toEqual(SECTION_INPUT)
      expect(stored?.typeId).toBe('mechanical.section')
      expect(stored?.findings).toHaveLength(value.findings.length)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('revises with the current expected_revision and rejects stale or missing baselines', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-draft-tool-'))
    const { port } = stubExport()
    const ctx = await ctxWith({ cwd: root, workRoot: root, exportFigure: port })
    try {
      const first = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: SECTION_INPUT,
      }, 'd1')
      if (first.isError === true) throw new Error(text(first))
      expect(first.value?.revision).toBe(1)

      const second = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: SECTION_INPUT_2,
        expected_revision: 1,
      }, 'd2')
      if (second.isError === true) throw new Error(text(second))
      expect(second.value?.revision).toBe(2)
      expect(second.value?.status).toBe('draft')
      const stored = await readFigureDraftFile(join(root, 'case-1'), 1)
      expect(stored?.revision).toBe(2)
      expect(stored?.input).toEqual(SECTION_INPUT_2)

      const stale = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: SECTION_INPUT,
        expected_revision: 1,
      }, 'd3')
      expect(stale.isError).toBe(true)
      expect(text(stale)).toContain('附图草稿修订号已变化')

      const missing = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: SECTION_INPUT,
      }, 'd4')
      expect(missing.isError).toBe(true)
      expect(text(missing)).toContain('expected_revision=2')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a baseline revision when no draft exists yet', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-draft-tool-'))
    const { port } = stubExport()
    const ctx = await ctxWith({ cwd: root, workRoot: root, exportFigure: port })
    try {
      const result = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: SECTION_INPUT,
        expected_revision: 1,
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('没有草稿')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('reopens a finalized draft into the next revision and keeps the frozen page', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-draft-tool-'))
    const { port } = stubExport()
    const ctx = await ctxWith({ cwd: root, workRoot: root, exportFigure: port })
    try {
      const first = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: SECTION_INPUT,
      }, 'r1')
      if (first.isError === true) throw new Error(text(first))
      const caseDir = join(root, 'case-1')
      const current = await readFigureDraftFile(caseDir, 1)
      if (current === undefined) throw new Error('expected stored draft')
      const finalized = finalizeFigureDraft(current, { expectedRevision: 1, pageDigest: 'd'.repeat(64) })
      await publishFigureDraft(caseDir, finalized, 1)

      const reopened = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: SECTION_INPUT_2,
        expected_revision: 1,
      }, 'r2')
      if (reopened.isError === true) throw new Error(text(reopened))
      expect(reopened.value?.revision).toBe(2)
      expect(reopened.value?.status).toBe('draft')
      const stored = await readFigureDraftFile(caseDir, 1)
      expect(stored?.frozenRevisions).toEqual([{ revision: 1, pageDigest: 'd'.repeat(64) }])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects unsupported types, legacy type ids, non-object input, and invalid figure content', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-draft-tool-'))
    const { port } = stubExport()
    const ctx = await ctxWith({ cwd: root, workRoot: root, exportFigure: port })
    try {
      const unsupported = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'software.flow',
        figure_input: { steps: [] },
      }, 'e1')
      expect(unsupported.isError).toBe(true)
      expect(text(unsupported)).toContain('尚未接入')

      const legacy = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'cross_section',
        figure_input: SECTION_INPUT,
      }, 'e2')
      expect(legacy.isError).toBe(true)
      expect(text(legacy)).toContain('必须写规范 id')

      const notObject = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: 'not-an-object',
      }, 'e3')
      expect(notObject.isError).toBe(true)
      expect(text(notObject)).toContain('figure_input 必须是 JSON 对象')

      const badContent = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: { sections: { parts: [] } },
      }, 'e4')
      expect(badContent.isError).toBe(true)
      expect(text(badContent)).toContain('输入校验失败')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects an unregistered type id', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-draft-tool-'))
    const { port } = stubExport()
    const ctx = await ctxWith({ cwd: root, workRoot: root, exportFigure: port })
    try {
      const result = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'no.such.type',
        figure_input: SECTION_INPUT,
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('type_id 未登记')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('applies deployment thresholds, style resolution, and export failure classification', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-draft-tool-'))
    const style = resolveDrawingStyle({ office: 'cnipa', typeId: 'mechanical.section' })
    const { port } = stubExport()
    const ctx = await ctxWith({
      cwd: root,
      workRoot: root,
      exportFigure: port,
      targetOffice: 'cnipa',
      resolveStyle: async () => style,
      figureFontMm: 3.2,
      leaderClearanceMm: 1.5,
      requireCuttingMarks: false,
      leaderLabelGapMm: 1.2,
      leaderLabelGapToleranceMm: 0.3,
      minFontMm: 2.5,
      minStrokeWidthThresholdMm: 0.1,
      minCharHeightThresholdMm: 2.5,
    })
    try {
      const result = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: SECTION_INPUT,
      })
      if (result.isError === true) throw new Error(text(result))
      const stored = await readFigureDraftFile(join(root, 'case-1'), 1)
      expect(stored?.renderContext?.renderOptions).toMatchObject({
        minFontMm: 2.5,
        labelGapMm: 1.2,
        labelGapToleranceMm: 0.3,
      })
      expect(typeof stored?.renderContext?.renderOptions.textClearanceMm).toBe('number')

      const failures: Array<{ outcome: InkscapeOutlineOutcome; expected: string }> = [
        { outcome: { ok: false, code: 'not_installed', error: 'missing' }, expected: 'Inkscape' },
        { outcome: { ok: false, code: 'aborted', error: 'cancel' }, expected: '已取消' },
        { outcome: { ok: false, code: 'render_failed', error: 'boom' }, expected: '预览 PNG 导出失败' },
      ]
      for (const entry of failures) {
        const failing = await ctxWith({
          cwd: root,
          workRoot: root,
          targetOffice: 'cnipa',
          exportFigure: async () => entry.outcome,
        })
        const failed = await runDraft(failing, {
          case_id: 'case-1',
          figure_number: 2,
          type_id: 'mechanical.section',
          figure_input: SECTION_INPUT,
        }, 'fail')
        expect(failed.isError).toBe(true)
        expect(text(failed)).toContain(entry.expected)
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('maps an aborted caller signal during export to tool_aborted', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-draft-tool-'))
    try {
      const controller = new AbortController()
      controller.abort()
      const tool = createDraftPatentFigureTool({
        cwd: root,
        workRoot: root,
        targetOffice: 'cnipa',
        exportFigure: async () => ({ ok: false, code: 'render_failed', error: 'late' }),
      })
      const error = await tool.execute({
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: SECTION_INPUT,
      }, { signal: controller.signal } as never).catch((reason: unknown) => reason)
      expect(error).toMatchObject({ code: 'tool_aborted' })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('maps an aborted OCS render to tool_aborted', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-draft-tool-'))
    try {
      const controller = new AbortController()
      controller.abort()
      const tool = createDraftPatentFigureTool({
        cwd: root,
        workRoot: root,
        targetOffice: 'cnipa',
        ocs: {
          subprocess: {
            spawn() {
              throw new Error('must not spawn')
            },
          },
        },
        exportFigure: stubExport().port,
      })
      const error = await tool.execute({
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: { entities: [{ type: 'line', role: 'ink', from: [0, 0], to: [10, 0] }] },
      }, { signal: controller.signal } as never).catch((reason: unknown) => reason)
      expect(error).toMatchObject({ code: 'tool_aborted' })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('maps a concurrent draft publish conflict to file_conflict', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-draft-tool-'))
    const { port } = stubExport()
    const ctx = await ctxWith({ cwd: root, workRoot: root, exportFigure: port })
    try {
      mkdirSync(join(root, 'case-1', 'figure-drafts'), { recursive: true })
      writeFileSync(`${figureDraftPath(join(root, 'case-1'), 1)}.lock`, `${process.pid}\n`, 'utf8')
      const result = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: SECTION_INPUT,
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('正在被其他操作写入')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }, 10_000)

  it('renders a first revision within the 150 ms draft budget (preview export measured separately)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-draft-tool-'))
    const { port } = stubExport()
    const ctx = await ctxWith({ cwd: root, workRoot: root, exportFigure: port })
    try {
      const started = performance.now()
      const result = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: SECTION_INPUT,
      }, 'perf')
      const elapsedMs = performance.now() - started
      expect(result.isError).toBe(false)
      expect(result.value?.revision).toBe(1)
      expect(elapsedMs).toBeLessThan(150)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('fails with setup guidance when the preview export port is missing', async () => {
    const root = mkdtempSync(join(tmpdir(), 'dsh-draft-tool-'))
    const ctx = await ctxWith({ cwd: root, workRoot: root })
    try {
      const result = await runDraft(ctx, {
        case_id: 'case-1',
        figure_number: 1,
        type_id: 'mechanical.section',
        figure_input: SECTION_INPUT,
      })
      expect(result.isError).toBe(true)
      expect(text(result)).toContain('Inkscape')
      expect(await readFigureDraftFile(join(root, 'case-1'), 1)).toBeUndefined()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
